import { listDocs, getDoc, putDoc, snapshot } from "./db.js";
import { accessOf } from "./access.js";
import { verifyRegistration, verifyAssertion, randomToken, hashToken, AuthError, b64u, unb64u } from "./webauthn.js";
import { forgetItemsOf } from "./plaid.js";
const SESSION_DAYS = 90;
const RENEW_AFTER = 7 * 864e5;
const STATE_MS = 5 * 6e4;
const MAX_MEMBERS = 4;
const enc = new TextEncoder();
const fail = (msg) => {
  throw new AuthError(msg);
};
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });
function site(request, env) {
  const u = new URL(env.PUBLIC_URL || request.url);
  return { origin: u.origin, rpId: u.hostname, secure: u.protocol === "https:" };
}
const cookieOf = (request, name) => {
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
};
const sessionCookie = (token, secure) => `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? "; Secure" : ""}`;
const clearCookie = (secure) => `sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
const listMembers = (db) => listDocs(db, "member");
const publicMember = (m) => ({ id: m.id, name: m.name, role: m.role });
const newMemberId = () => `m${randomToken(9).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6).padEnd(6, "0")}`;
async function kvRows(ctx, prefix) {
  const rows = await ctx.db.all("SELECT k, v FROM kv WHERE substr(k, 1, ?) = ? AND (exp IS NULL OR exp > ?)", [prefix.length, prefix, Date.now()]);
  return rows.map((r) => ({ ...JSON.parse(r.v), key: r.k }));
}
async function claim(ctx, key, ttlSeconds) {
  const exp = ttlSeconds ? Date.now() + ttlSeconds * 1e3 : null;
  return (await ctx.db.run("INSERT INTO kv (k, v, exp) VALUES (?, ?, ?) ON CONFLICT (k) DO NOTHING", [key, String(Date.now()), exp])).changes === 1;
}
async function take(ctx, key) {
  const row = await ctx.db.first("SELECT v, exp FROM kv WHERE k = ?", [key]);
  if (!row || row.exp && row.exp < Date.now()) return null;
  const { changes } = await ctx.db.run("DELETE FROM kv WHERE k = ?", [key]);
  return changes ? JSON.parse(row.v) : null;
}
async function hmacKey(ctx) {
  let k = await ctx.kv.get("authkey");
  if (!k) {
    await ctx.db.run("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO NOTHING", ["authkey", randomToken(32)]);
    k = await ctx.kv.get("authkey");
  }
  return crypto.subtle.importKey("raw", unb64u(k), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function signState(ctx, payload) {
  const body = b64u(enc.encode(JSON.stringify({ ...payload, n: randomToken(12), exp: Date.now() + STATE_MS })));
  return `${body}.${b64u(await crypto.subtle.sign("HMAC", await hmacKey(ctx), enc.encode(body)))}`;
}
async function readState(ctx, state, type) {
  const [body, sig] = String(state || "").split(".");
  let p = null;
  try {
    if (await crypto.subtle.verify("HMAC", await hmacKey(ctx), unb64u(sig), enc.encode(body))) p = JSON.parse(new TextDecoder().decode(unb64u(body)));
  } catch {
  }
  if (!p || p.t !== type) fail("That request didn\u2019t check out. Try again.");
  if (p.exp < Date.now()) fail("That request expired. Try again.");
  return p;
}
const challengeOf = async (state) => b64u(await crypto.subtle.digest("SHA-256", enc.encode(state)));
async function useState(ctx, state) {
  if (!await claim(ctx, `used:${await hashToken(state)}`, 600)) fail("That request was already used. Try again.");
}
async function newSession(ctx, memberId, credId) {
  const token = randomToken(32);
  const now = Date.now();
  await ctx.kv.put(`sess:${await hashToken(token)}`, JSON.stringify({ member: memberId, cred: credId || null, created: now, renewed: now }), { expirationTtl: SESSION_DAYS * 86400 });
  return token;
}
async function claimOwner(ctx) {
  if (await claim(ctx, "owner")) return true;
  if ((await listMembers(ctx.db)).length) return false;
  const row = await ctx.db.first("SELECT v FROM kv WHERE k = 'owner'");
  if (row && Date.now() - Number(row.v) < 6e4) return false;
  await ctx.db.run("DELETE FROM kv WHERE k = 'owner'");
  return claim(ctx, "owner");
}
async function createOwner(ctx, { name, email }) {
  if (!await claimOwner(ctx)) return null;
  const id = newMemberId();
  await putDoc(ctx.db, "member", id, { name: name || "Me", role: "owner", email: email || null, userHandle: randomToken(16), created: (new Date()).toISOString() });
  await ctx.db.batch([
    ["UPDATE docs SET owner = ? WHERE kind IN ('account', 'debt', 'sub', 'note', 'income') AND owner = 'joint'", [id]],
    ["INSERT OR IGNORE INTO history (date, scope, debt, cash, parts) SELECT date, ?, debt, cash, parts FROM history WHERE scope = ?", [`${id}:all`, "all"]],
    ["INSERT OR IGNORE INTO history (date, scope, debt, cash, parts) SELECT date, ?, debt, cash, parts FROM history WHERE scope = ?", [`${id}:${id}`, "all"]],
    ["INSERT OR IGNORE INTO kv (k, v, exp) SELECT 'schedule:' || ?, v, exp FROM kv WHERE k = 'schedule'", [id]],
    ["INSERT OR IGNORE INTO kv (k, v, exp) SELECT 'checks:' || ?, v, exp FROM kv WHERE k = 'checks'", [id]],
    ["UPDATE kv SET v = json_set(v, '$.member', ?) WHERE k LIKE 'sub:%' AND json_valid(v) AND json_extract(v, '$.member') IS NULL", [id]]
  ]);
  const items = await ctx.kv.get("plaid:items", "json") || [];
  if (items.some((i) => !i.owner)) await ctx.kv.put("plaid:items", JSON.stringify(items.map((i) => ({ ...i, owner: i.owner || id }))));
  return getDoc(ctx.db, "member", id);
}
async function createMember(ctx, { name, userHandle }) {
  const id = newMemberId();
  await putDoc(ctx.db, "member", id, { name, role: "member", email: null, userHandle, created: (new Date()).toISOString() });
  const owner = (await listMembers(ctx.db)).find((m) => m.role === "owner");
  if (owner && !await ctx.db.first("SELECT 1 AS x FROM docs WHERE private = 1 LIMIT 1")) {
    await ctx.db.run(`INSERT OR IGNORE INTO history (date, scope, debt, cash, parts)
      SELECT date, ? || substr(scope, ?), debt, cash, parts FROM history WHERE scope IN (?, ?)`, [id, owner.id.length + 1, `${owner.id}:all`, `${owner.id}:${owner.id}`]);
  }
  await snapshot(ctx.db, ctx.today());
  return getDoc(ctx.db, "member", id);
}
async function identify(request, ctx) {
  const sid = cookieOf(request, "sid");
  if (sid && /^[A-Za-z0-9_-]{20,100}$/.test(sid)) {
    const key = `sess:${await hashToken(sid)}`;
    const s = await ctx.kv.get(key, "json");
    const m = s && await getDoc(ctx.db, "member", s.member);
    if (m) {
      let renew = null;
      if (Date.now() - (s.renewed || s.created) > RENEW_AFTER) {
        await ctx.kv.put(key, JSON.stringify({ ...s, renewed: Date.now() }), { expirationTtl: SESSION_DAYS * 86400 });
        renew = sessionCookie(sid, site(request, ctx.env).secure);
      }
      return { member: m, via: "session", cred: s.cred || null, renew };
    }
  }
  const email = ctx.accessEmail || ctx.devEmail;
  if (email) {
    const via = ctx.accessEmail ? "access" : "dev";
    const members = await listMembers(ctx.db);
    const m = members.find((x) => x.email && x.email.toLowerCase() === email.toLowerCase());
    if (m) return { member: m, via };
    if (!members.length) {
      let owner = await createOwner(ctx, { email });
      for (let i = 0; !owner && i < 20; i++) {
        await new Promise((r) => setTimeout(r, 100));
        owner = (await listMembers(ctx.db)).find((x) => x.email === email);
      }
      if (owner) return { member: owner, via };
    }
  }
  return null;
}
const credsOf = async (ctx, memberId) => (await kvRows(ctx, "cred:")).filter((c) => !memberId || c.member === memberId);
const deviceLabel = (ua = "") => /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows PC" : /Linux/.test(ua) ? "Linux computer" : "Device";
async function endSessions(ctx, match) {
  for (const s of await kvRows(ctx, "sess:")) if (match(s)) await ctx.kv.delete(s.key);
}
async function bump(ctx, key) {
  const now = Date.now();
  const row = await ctx.db.first(`INSERT INTO kv (k, v, exp) VALUES (?, '1', ?)
    ON CONFLICT (k) DO UPDATE SET v = CASE WHEN exp < ? THEN '1' ELSE CAST(CAST(v AS INTEGER) + 1 AS TEXT) END,
      exp = CASE WHEN exp < ? THEN excluded.exp ELSE exp END
    RETURNING v`, [key, now + 36e5, now, now]);
  return Number(row?.v || 1);
}
const SETUP_TRIES = { perIp: 10, all: 50 };
async function checkSetupCode(ctx, code, request) {
  const secret = enc.encode(String(ctx.env.SETUP_CODE || ""));
  if (secret.length < 12) fail("The SETUP_CODE secret needs at least 12 characters. Change it in your host\u2019s settings.");
  const ipKey = `ratelimit:setup:${await hashToken(request.headers.get("CF-Connecting-IP") || "direct")}`;
  const tooMany = "Too many setup code tries. Try again in an hour.";
  if (Number(await ctx.kv.get("ratelimit:setup") || 0) >= SETUP_TRIES.all || Number(await ctx.kv.get(ipKey) || 0) >= SETUP_TRIES.perIp) fail(tooMany);
  if (await bump(ctx, "ratelimit:setup") > SETUP_TRIES.all || await bump(ctx, ipKey) > SETUP_TRIES.perIp) fail(tooMany);
  const a = enc.encode(String(code || ""));
  let diff = a.length ^ secret.length;
  for (let i = 0; i < Math.max(a.length, secret.length); i++) diff |= (a[i] || 0) ^ (secret[i] || 0);
  if (diff) fail("That setup code isn\u2019t right.");
}
const householdName = async (ctx) => (await getDoc(ctx.db, "settings", "household"))?.householdName || "Budget";
const inviteFor = async (ctx, token) => token ? ctx.kv.get(`invite:${await hashToken(String(token))}`, "json") : null;
const INVITE_GONE = "This invite link has expired or was already used. Ask for a new one.";
async function handleAuth(request, ctx, who) {
  const path = new URL(request.url).pathname;
  const { origin, rpId, secure } = site(request, ctx.env);
  const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
  try {
    if (path === "/api/auth/status") {
      const members = await listMembers(ctx.db);
      return json({
        signedIn: !!who,
        me: who ? publicMember(who.member) : null,
        via: who?.via || null,
        hasPasskey: who ? (await credsOf(ctx, who.member.id)).length > 0 : false,
        setupNeeded: !members.length,
        canSetup: !members.length && !!ctx.env.SETUP_CODE,
        canRecover: !!ctx.env.SETUP_CODE,
        household: await householdName(ctx)
      });
    }
    if (path === "/api/auth/invite") {
      const inv = await inviteFor(ctx, body.invite);
      if (!inv) return json({ error: INVITE_GONE }, 404);
      const forName = inv.kind === "device" ? (await getDoc(ctx.db, "member", inv.member))?.name : inv.name;
      const by = (await getDoc(ctx.db, "member", inv.by))?.name || "";
      return json({ kind: inv.kind, household: await householdName(ctx), name: forName || "", by });
    }
    if (path === "/api/auth/register/options") {
      const members = await listMembers(ctx.db);
      let action;
      let member = null;
      let invite = null;
      const name = String(body.name || "").trim().slice(0, 40);
      if (body.invite) {
        const inv = await inviteFor(ctx, body.invite);
        if (!inv) fail(INVITE_GONE);
        invite = await hashToken(String(body.invite));
        if (inv.kind === "device") {
          action = "device";
          member = await getDoc(ctx.db, "member", inv.member);
          if (!member) fail("That person isn\u2019t in this household anymore.");
        } else {
          if (members.length >= MAX_MEMBERS) fail("This household is full.");
          if (!name) fail("Enter your name.");
          action = "join";
        }
      } else if (who) {
        action = "self";
        member = who.member;
      } else if (!members.length) {
        if (!ctx.env.SETUP_CODE) fail("Add a SETUP_CODE secret in your host\u2019s settings first (12 or more characters), then enter it here.");
        if (!name) fail("Enter your name.");
        await checkSetupCode(ctx, body.code, request);
        action = "setup";
      } else if (body.code) {
        if (!ctx.env.SETUP_CODE) fail("This budget has no setup code. Sign in, or ask for an invite link.");
        await checkSetupCode(ctx, body.code, request);
        action = "recover";
        member = members.find((m) => m.role === "owner");
      } else {
        fail("Sign in first, or use an invite link.");
      }
      const userHandle = member?.userHandle || randomToken(16);
      const state = await signState(ctx, { t: "reg", action, member: member?.id || null, invite, name, userHandle });
      const label = member?.name || name || "Me";
      return json({
        state,
        challenge: await challengeOf(state),
        userHandle,
        options: {
          rp: { name: await householdName(ctx), id: rpId },
          user: { name: label, displayName: label },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
          authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
          attestation: "none",
          timeout: 12e4,
          excludeCredentials: member ? (await credsOf(ctx, member.id)).map((c) => ({ type: "public-key", id: c.id })) : []
        }
      });
    }
    if (path === "/api/auth/register/verify") {
      const p = await readState(ctx, body.state, "reg");
      const cred = await verifyRegistration(body.credential, { challenge: await challengeOf(body.state), origin, rpId });
      await useState(ctx, body.state);
      if (await ctx.kv.get(`cred:${cred.id}`)) fail("That passkey is already set up.");
      if (p.action === "join" || p.action === "device") {
        if (!await take(ctx, `invite:${p.invite}`)) fail(INVITE_GONE);
      }
      let member;
      if (p.action === "setup") {
        member = await createOwner(ctx, { name: p.name });
        if (!member) fail("This budget is already set up. Sign in instead.");
      } else if (p.action === "join") {
        if ((await listMembers(ctx.db)).length >= MAX_MEMBERS) fail("This household is full.");
        member = await createMember(ctx, { name: p.name, userHandle: p.userHandle });
      } else {
        member = await getDoc(ctx.db, "member", p.member);
        if (!member) fail("That person isn\u2019t in this household anymore.");
      }
      await ctx.kv.put(`cred:${cred.id}`, JSON.stringify({
        id: cred.id,
        member: member.id,
        jwk: cred.jwk,
        alg: cred.alg,
        signCount: cred.signCount,
        created: (new Date()).toISOString(),
        lastUsed: (new Date()).toISOString(),
        device: deviceLabel(request.headers.get("User-Agent") || "")
      }));
      const token = await newSession(ctx, member.id, cred.id);
      const old = cookieOf(request, "sid");
      if (old && /^[A-Za-z0-9_-]{20,100}$/.test(old)) await ctx.kv.delete(`sess:${await hashToken(old)}`);
      return json({ ok: true, me: publicMember(member) }, 200, { "Set-Cookie": sessionCookie(token, secure) });
    }
    if (path === "/api/auth/login/options") {
      const state = await signState(ctx, { t: "login" });
      return json({ state, challenge: await challengeOf(state), options: { rpId, userVerification: "required", timeout: 12e4 } });
    }
    if (path === "/api/auth/login/verify") {
      await readState(ctx, body.state, "login");
      const id = String(body.credential?.rawId || "");
      const stored = /^[A-Za-z0-9_-]{8,1400}$/.test(id) && await ctx.kv.get(`cred:${id}`, "json");
      if (!stored) fail("This passkey isn\u2019t set up for this budget (it may have been removed). Sign in another way, or ask for a new invite.");
      const signCount = await verifyAssertion(body.credential, stored, { challenge: await challengeOf(body.state), origin, rpId });
      await useState(ctx, body.state);
      const member = await getDoc(ctx.db, "member", stored.member);
      if (!member) fail("That person isn\u2019t in this household anymore.");
      await ctx.kv.put(`cred:${id}`, JSON.stringify({ ...stored, signCount, lastUsed: (new Date()).toISOString() }));
      const token = await newSession(ctx, member.id, id);
      return json({ ok: true, me: publicMember(member) }, 200, { "Set-Cookie": sessionCookie(token, secure) });
    }
    if (path === "/api/auth/logout") {
      const sid = cookieOf(request, "sid");
      if (sid && /^[A-Za-z0-9_-]{20,100}$/.test(sid)) await ctx.kv.delete(`sess:${await hashToken(sid)}`);
      return json({ ok: true }, 200, { "Set-Cookie": clearCookie(secure) });
    }
  } catch (e) {
    if (e instanceof AuthError) return json({ error: e.message }, 400);
    throw e;
  }
  return json({ error: "Not found." }, 404);
}
async function handleHousehold(request, ctx) {
  const path = new URL(request.url).pathname;
  const m = request.method;
  const me = ctx.me;
  const isOwner = me.role === "owner";
  const body = m === "GET" ? {} : await request.json().catch(() => ({}));
  const { origin } = site(request, ctx.env);
  const members = await listMembers(ctx.db);
  const nameOf = (id) => members.find((x) => x.id === id)?.name || "";
  try {
    if (path === "/api/household" && m === "GET") {
      const invites = (await kvRows(ctx, "invite:")).filter((inv) => isOwner || inv.by === me.id).map((inv) => ({ id: inv.key.slice(7, 19), kind: inv.kind, name: inv.kind === "device" ? nameOf(inv.member) : inv.name, by: nameOf(inv.by), created: inv.created }));
      const devices = (await credsOf(ctx, me.id)).map((c) => ({ id: c.id, device: c.device, created: c.created, lastUsed: c.lastUsed, current: c.id === ctx.cred }));
      return json({ me: publicMember(me), via: ctx.via, members: members.map(publicMember), devices, invites, max: MAX_MEMBERS });
    }
    if (path === "/api/household/invite" && m === "POST") {
      const kind = body.kind === "device" ? "device" : "join";
      if (kind === "join" && !isOwner) fail("Only the person who set up the budget can invite someone.");
      if (kind === "join" && members.length >= MAX_MEMBERS) fail("This household is full.");
      if (kind === "join" && (!me.name || me.name === "Me")) fail("Add your name first (above), so they know whose budget it is.");
      const token = randomToken(24);
      const days = kind === "join" ? 7 : 1;
      await ctx.kv.put(`invite:${await hashToken(token)}`, JSON.stringify({
        kind,
        member: kind === "device" ? me.id : null,
        name: String(body.name || "").trim().slice(0, 40),
        by: me.id,
        created: (new Date()).toISOString()
      }), { expirationTtl: days * 86400 });
      return json({ url: `${origin}/#invite=${token}`, days });
    }
    if (path === "/api/household/invite" && m === "DELETE") {
      for (const inv of await kvRows(ctx, "invite:")) {
        if (inv.key.slice(7, 19) === String(body.id || "") && (isOwner || inv.by === me.id)) await ctx.kv.delete(inv.key);
      }
      return json({ ok: true });
    }
    if (path === "/api/household/device" && m === "DELETE") {
      const c = /^[A-Za-z0-9_-]{8,1400}$/.test(String(body.id || "")) && await ctx.kv.get(`cred:${body.id}`, "json");
      if (!c || c.member !== me.id) fail("Not found.");
      await ctx.kv.delete(`cred:${c.id}`);
      await endSessions(ctx, (s) => s.cred === c.id);
      return json({ ok: true });
    }
    if (path === "/api/household/me" && m === "PUT") {
      const next = { ...me };
      if (body.name !== void 0) {
        next.name = String(body.name || "").trim();
        if (!next.name || next.name.length > 40) fail("Name: 1 to 40 characters.");
      }
      if (body.budget !== void 0) {
        const weekly = Number(String(body.budget?.weeklyEveryday ?? "").replace(/[$,\s]/g, ""));
        if (!Number.isFinite(weekly) || weekly < 0 || weekly > 1e6) fail("Spending money per week: must be a number.");
        let acct = body.budget?.everydayAccount || null;
        if (acct === "_hidden") acct = me.budget?.everydayAccount || null;
        else if (acct) {
          const doc = await getDoc(ctx.db, "account", String(acct));
          if (!doc || accessOf(doc, me) !== "full") fail("Kept in: pick one of your accounts.");
        }
        next.budget = { weeklyEveryday: Math.round(weekly * 100) / 100, everydayAccount: acct };
      }
      const { id, _owner, _private, _pos, ...data } = next;
      await putDoc(ctx.db, "member", me.id, data);
      return json({ ok: true, me: publicMember(next) });
    }
    if (path === "/api/household/member" && m === "DELETE") {
      if (!isOwner) fail("Only the person who set up the budget can remove someone.");
      const id = String(body.id || "");
      if (id === me.id) fail("You can\u2019t remove yourself.");
      if (!members.some((x) => x.id === id)) fail("Not found.");
      await forgetItemsOf(ctx, id);
      await ctx.db.batch([
        ["DELETE FROM docs WHERE kind = 'member' AND id = ?", [id]],
        ["UPDATE docs SET owner = ? WHERE owner = ? AND private = 0 AND kind != 'member'", [me.id, id]],
        ["UPDATE docs SET private = 1 WHERE owner = ? AND private = 2", [id]],
        ["DELETE FROM history WHERE scope LIKE ? OR scope LIKE ?", [`${id}:%`, `%:${id}`]],
        ["DELETE FROM kv WHERE k IN (?, ?, ?)", [`schedule:${id}`, `checks:${id}`, `follow:${id}`]],
        ["DELETE FROM kv WHERE k LIKE 'sub:%' AND json_extract(v, '$.member') = ?", [id]]
      ]);
      for (const c of await credsOf(ctx, id)) await ctx.kv.delete(c.key);
      for (const inv of await kvRows(ctx, "invite:")) if (inv.by === id || inv.member === id) await ctx.kv.delete(inv.key);
      await endSessions(ctx, (s) => s.member === id);
      await snapshot(ctx.db, ctx.today());
      return json({ ok: true });
    }
  } catch (e) {
    if (e instanceof AuthError) return json({ error: e.message }, 400);
    throw e;
  }
  return json({ error: "Not found." }, 404);
}
export {
  MAX_MEMBERS,
  credsOf,
  handleAuth,
  handleHousehold,
  identify,
  kvRows,
  listMembers,
  publicMember,
  sessionCookie,
  site
};
