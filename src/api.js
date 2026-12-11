import { KINDS, cleanRecord, cleanTx, InvalidError } from "../public/lib/schema.js";
import { assemble, planFor, fullPayData, scheduledPush, cleanSchedule, DEFAULT_SCHEDULE, NOTIFY_TOPICS, toUpdate, updateReminder, addMonths } from "../public/lib/plan.js";
import { listDocs, getDoc, putDoc, setDocAccess, deleteDoc, getSettings, SETTINGS, txOut, getTx, upsertTxSql, snapshot } from "./db.js";
import { accessOf, accessById, balanceView, hideRefs, keepHiddenRefs, refValues, txFor, ownership, HIDE } from "./access.js";
import { identify, handleAuth, handleHousehold, listMembers, publicMember, credsOf, kvRows, site } from "./auth.js";
import { ruleMatches } from "./categorize.js";
import { linkToken, exchange, removeItem, syncIfDue, linkInfo, setLink } from "./plaid.js";
import { vapidKeys, sendPush } from "./push.js";
const json = (body2, status = 200) => new Response(JSON.stringify(body2), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const bad = (msg, status = 400) => json({ error: msg }, status);
async function body(request) {
  const text = await request.text();
  if (text.length > 512 * 1024) throw new InvalidError("Too much data in one request.");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new InvalidError("Not valid JSON.");
  }
}
const strip = (d) => Object.fromEntries(Object.entries(d).filter(([k]) => !k.startsWith("_")));
const slug = (s) => String(s || "item").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "item";
class Forbidden extends Error {
}
async function newId(ctx, kind, name) {
  for (; ; ) {
    const tail = Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
    const id = `${slug(name).slice(0, 18).replace(/-+$/, "")}-${tail}`;
    if (!await idTaken(ctx, kind, id)) return id;
  }
}
async function idTaken(ctx, kind, id) {
  const kinds = kind === "account" || kind === "debt" ? ["account", "debt"] : [kind];
  return !!await ctx.db.first(`SELECT 1 AS x FROM docs WHERE id = ? AND kind IN (${kinds.map(() => "?").join(", ")})`, [id, ...kinds]);
}
async function visibility(ctx) {
  const rows = (await ctx.db.all("SELECT kind, id, owner, private FROM docs WHERE kind IN ('account', 'debt')")).map((r) => ({ kind: r.kind, id: r.id, _owner: r.owner, _private: r.private }));
  const level = accessById(rows, ctx.me);
  return {
    access: (id) => level.get(id),
    visible: new Set([...level].filter(([, a]) => a).map(([id]) => id)),
    refs(levels = ["full", "balance"], keep = []) {
      const out = { account: new Set(), debt: new Set() };
      for (const r of rows) if (levels.includes(level.get(r.id)) || keep.includes(r.id)) out[r.kind].add(r.id);
      return out;
    }
  };
}
async function readAll(ctx, { since } = {}) {
  const { db, me } = ctx;
  const from = since || addMonths(ctx.today().slice(0, 7), -13) + "-01";
  const [rows, txRows, hist] = await db.batch([
    ["SELECT kind, id, owner, private, data FROM docs WHERE kind != 'member' ORDER BY kind, pos, id", []],
    ["SELECT * FROM tx WHERE date >= ? AND account NOT LIKE 'plaid:%' ORDER BY date DESC, id", [from]],
    me ? ["SELECT date, scope, debt, cash, parts FROM history WHERE substr(scope, 1, ?) = ? ORDER BY date", [me.id.length + 1, `${me.id}:`]] : ["SELECT date, scope, debt, cash, parts FROM history WHERE scope = 'all' ORDER BY date", []]
  ]);
  const all = rows.map((r) => ({ kind: r.kind, doc: { id: r.id, ...JSON.parse(r.data), _owner: r.owner, _private: r.private } }));
  const access = accessById(all.map((x) => ({ ...x.doc, kind: x.kind })), me);
  const visible = new Set([...access].filter(([, a]) => a).map(([id]) => id));
  const docs = { account: [], debt: [], bill: [], sub: [], utility: [], note: [], income: [], settings: [] };
  for (const { kind, doc } of all) {
    const a = accessOf(doc, me);
    if (!a || !docs[kind]) continue;
    docs[kind].push(hideRefs(kind, a === "balance" ? balanceView(kind, doc) : doc, visible));
  }
  const settings = hideRefs("settings", strip(docs.settings.find((d) => d.id === "household") || {}), visible);
  delete settings.id;
  const everyday = new Set(settings.everydayCategories || []);
  const historyBy = {};
  for (const h of hist) (historyBy[me ? h.scope.slice(me.id.length + 1) : "all"] ||= []).push({ date: h.date, debt: h.debt, cash: h.cash, ...h.parts ? { parts: JSON.parse(h.parts) } : {} });
  const linkable = all.filter((x) => x.kind === "account" || x.kind === "debt");
  return {
    today: ctx.today(),
    settings,
    incomes: docs.income,
    accounts: docs.account,
    debts: docs.debt,
    bills: docs.bill,
    subs: docs.sub,
    utilities: Object.fromEntries(docs.utility.map(({ id, _owner, _private, ...u }) => [id, u])),
    notes: docs.note,
    transactions: txRows.map(txOut).map((t) => txFor(t, access.get(t.account), me, everyday)).filter(Boolean),
    history: historyBy.all || [],
    historyBy,
    links: await linkInfo(ctx, linkable, (id) => access.get(id) === "full"),
    // The payday steps this person checked off: done steps count before the bank shows them (withDoneSteps).
    checks: me ? await ctx.kv.get(`checks:${me.id}`, "json") || {} : {},
    // The plan this person follows: 'plan' (pay as it's been coming in) or 'full' (full paychecks and the
    // vacation fund, from today on: fullPayData). The app's pages and their notifications go by it.
    follow: me && await ctx.kv.get(`follow:${me.id}`) === "full" ? "full" : "plan",
    household: me ? {
      me: publicMember(me),
      // Each person's own spending money (for separate money), with their account hidden if you can't see it.
      members: (ctx.members || []).map((m) => ({
        ...publicMember(m),
        budget: m.budget ? { ...m.budget, everydayAccount: m.budget.everydayAccount && !visible.has(m.budget.everydayAccount) ? "_hidden" : m.budget.everydayAccount } : null
      })),
      via: ctx.via,
      hasPasskey: ctx.via === "session" || (await credsOf(ctx, me.id)).length > 0
    } : null
  };
}
const loadPlanData = async (ctx) => {
  const raw = await readAll(ctx);
  const data = planFor(assemble(raw), ctx.me?.id);
  return raw.follow === "full" && fullPayData(data, ctx.today()) || data;
};
async function applyUpdates(ctx, updates) {
  let applied = 0;
  const done = new Set((await ctx.db.all("SELECT k FROM meta WHERE substr(k, 1, 7) = 'update:'")).map((r) => r.k.slice(7)));
  for (const u of updates) {
    if (!u?.id || done.has(u.id)) continue;
    try {
      const r = (await visibility({ ...ctx, me: null })).refs();
      const now = (new Date()).toISOString();
      const steps = [];
      for (const [kind, list] of [["debt", u.debts], ["account", u.accounts], ["utility", u.utilities], ["bill", u.bills], ["note", u.notes], ["income", u.incomes]]) {
        for (const [id, given] of Object.entries(list || {})) {
          const cur = await getDoc(ctx.db, kind, id);
          if (kind === "note" && (!cur || given.ifText && !String(cur.text || "").startsWith(given.ifText))) continue;
          if (given.new) {
            if (await idTaken(ctx, kind, id)) throw new InvalidError(`${kind} "${id}": that id is taken`);
            const { new: _, ...fields2 } = given;
            const data2 = cleanRecord(kind, fields2, {}, r, { today: ctx.today() });
            delete data2.id;
            if (kind === "debt") data2.start = { balance: data2.balance, date: ctx.today() };
            const owner = (await ctx.db.first("SELECT id FROM docs WHERE kind = 'member' AND json_extract(data, '$.role') = 'owner'"))?.id || "joint";
            steps.push([`INSERT INTO docs (kind, id, owner, private, pos, data, updated)
              VALUES (?, ?, ?, 0, (SELECT COALESCE(MAX(pos), -1) + 1 FROM docs WHERE kind = ?), ?, ?)`, [kind, id, owner, kind, JSON.stringify(data2), now]]);
            continue;
          }
          if (!cur) throw new InvalidError(`no ${kind} "${id}"`);
          const fields = given.months ? { ...given, months: { ...cur.months, ...Object.fromEntries(Object.entries(given.months).map(([m, v]) => [m, { ...cur.months?.[m], ...v }])) } } : given;
          const data = cleanRecord(kind, fields, strip(cur), r, { today: ctx.today() });
          delete data.id;
          steps.push(["UPDATE docs SET data = ?, updated = ? WHERE kind = ? AND id = ?", [JSON.stringify(data), now, kind, id]]);
        }
      }
      const tx = (u.tx || []).map((t, i) => ({ ...cleanTx(t, {}, r, { today: ctx.today() }), id: `upd-${u.id}-${i}`, source: "manual", edited: 1 }));
      if (tx.length) steps.push(upsertTxSql(tx, { keepUserFields: false }));
      steps.push(["INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO NOTHING", [`update:${u.id}`, now]]);
      await ctx.db.batch(steps);
      applied++;
    } catch (e) {
      console.error(`update ${u.id} not applied:`, e.message);
    }
  }
  if (applied) await snapshot(ctx.db, ctx.today());
  return applied;
}
async function editable(ctx, kind, id) {
  const cur = await getDoc(ctx.db, kind, id);
  if (!cur) return null;
  const a = accessOf(cur, ctx.me);
  if (!a) return null;
  if (a !== "full") throw new Forbidden(`Only ${ctx.members.find((m) => m.id === cur._owner)?.name || "its owner"} can change this.`);
  return cur;
}
async function createDoc(ctx, kind, input) {
  const v = await visibility(ctx);
  const data = cleanRecord(kind, keepHiddenRefs(kind, input, {}), {}, v.refs(), { today: ctx.today() });
  const { owner, priv } = ownership(kind, input, null, ctx.me, ctx.members || []);
  if (kind === "debt") data.start = { balance: data.balance, date: ctx.today() };
  const id = await newId(ctx, kind, data.name || data.text);
  await putDoc(ctx.db, kind, id, data, { owner, priv });
  if (kind === "account" || kind === "debt") await snapshot(ctx.db, ctx.today());
  return hideRefs(kind, { id, ...data, _owner: owner, _private: priv }, new Set([...v.visible, id]));
}
async function updateDoc(ctx, kind, id, input) {
  const cur = await editable(ctx, kind, id);
  if (!cur) return null;
  const base = strip(cur);
  const v = await visibility(ctx);
  const r = v.refs(["full", "balance"], refValues(kind, base));
  r.debt.delete(id);
  const data = cleanRecord(kind, keepHiddenRefs(kind, input, base), base, r, { today: ctx.today() });
  delete data.id;
  const { owner, priv } = ownership(kind, input, cur, ctx.me, ctx.members || []);
  await putDoc(ctx.db, kind, id, data);
  if (owner !== cur._owner || priv !== cur._private) await setDocAccess(ctx.db, kind, id, owner, priv);
  if (kind === "account" || kind === "debt") await snapshot(ctx.db, ctx.today());
  return hideRefs(kind, { id, ...data, _owner: owner, _private: priv }, v.visible);
}
async function removeDoc(ctx, kind, id) {
  const { db } = ctx;
  if (!await editable(ctx, kind, id)) return 0;
  if (kind === "account") {
    const s = await getSettings(db);
    const uses = [];
    if ([s.pay?.account, s.everydayAccount, s.emergencyFund?.account, s.emergencyFund?.buffer?.account].includes(id)) uses.push("Income & budget settings");
    for (const k of ["debt", "bill", "sub", "income"]) {
      for (const d of await listDocs(db, k)) if ([d.paidFrom, d.chargedTo, d.moveTo, d.account].includes(id)) uses.push(accessOf(d, ctx.me) ? d.name : "something only its owner sees");
    }
    const { n: n2, seen } = await db.first("SELECT COUNT(*) AS n, SUM(hidden = 0 OR hidden_by = ?) AS seen FROM tx WHERE account = ?", [ctx.me?.id ?? null, id]);
    if (n2) uses.push(seen ? `${seen} transaction${seen === 1 ? "" : "s"}` : "transactions");
    if (uses.length) throw new InvalidError(`Still used by: ${[...new Set(uses)].slice(0, 6).join(", ")}${uses.length > 6 ? "\u2026" : ""}. Change those first.`);
  }
  if (kind === "debt") {
    await db.batch([
      ["UPDATE tx SET account = 'plaid:' || ext_acct WHERE account = ? AND source = 'plaid' AND ext_acct IS NOT NULL", [id]],
      ["DELETE FROM tx WHERE account = ?", [id]]
    ]);
    for (const k of ["debt", "sub"]) {
      for (const d of await listDocs(db, k)) {
        if (d.payBefore === id || d.chargedTo === id) {
          if (d.payBefore === id) d.payBefore = null;
          if (d.chargedTo === id) d.chargedTo = null;
          await putDoc(db, k, d.id, strip(d));
        }
      }
    }
  }
  const n = await deleteDoc(db, kind, id);
  if (kind === "account" || kind === "debt") await snapshot(db, ctx.today());
  return n;
}
async function editableTx(ctx, id) {
  const cur = await getTx(ctx.db, id);
  if (!cur) return null;
  if (ctx.me && (await visibility(ctx)).access(cur.account) !== "full") return null;
  if (cur.hidden && ctx.me && cur.hiddenBy !== ctx.me.id) {
    if (cur.hidden === "hidden") return null;
    throw new Forbidden("Only the person who made this private can change it.");
  }
  return cur;
}
async function createTx(ctx, input) {
  const t = cleanTx(input, {}, (await visibility(ctx)).refs(["full"]), { today: ctx.today() });
  const id = `m-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const hide = hideMode(input);
  await ctx.db.batch([upsertTxSql([{ ...t, id, source: "manual", edited: 1, hidden: hide || 0, hidden_by: hide ? ctx.me?.id : null }], { keepUserFields: false })]);
  if (!hide) await addCategory(ctx, t.category, t.account);
  await snapshot(ctx.db, ctx.today());
  return getTx(ctx.db, id);
}
function hideMode(input) {
  if (input._hide === void 0 || input._hide === null) return void 0;
  const mode = HIDE[input._hide];
  if (mode === void 0) throw new InvalidError("Hide: not one of the choices.");
  return mode;
}
async function updateTx(ctx, id, input) {
  const cur = await editableTx(ctx, id);
  if (!cur) return null;
  const limited = cur.source === "plaid";
  const t = cleanTx(input, cur, (await visibility(ctx)).refs(["full"]), { today: ctx.today(), limited });
  const hide = hideMode(input);
  const hidden = hide ?? HIDE[cur.hidden || ""];
  await ctx.db.run(
    `UPDATE tx SET date = ?, description = ?, amount = ?, account = ?, category = ?, note = ?, hidden = ?, hidden_by = ?,
    edited = edited OR ?, updated = ? WHERE id = ?`,
    [
      t.date,
      t.description,
      t.amount,
      t.account,
      t.category,
      t.note || null,
      hidden,
      hidden ? (hide === void 0 ? cur.hiddenBy : ctx.me?.id) || null : null,
      t.category !== cur.category ? 1 : 0,
      (new Date()).toISOString(),
      id
    ]
  );
  if (!hidden) await addCategory(ctx, t.category, t.account);
  await snapshot(ctx.db, ctx.today());
  return getTx(ctx.db, id);
}
async function addCategory(ctx, cat, account) {
  if (account) {
    const docs = await ctx.db.all("SELECT private FROM docs WHERE id = ? AND kind IN ('account', 'debt')", [account]);
    if (docs.some((d) => d.private)) return;
  }
  const s = await getSettings(ctx.db);
  if (cat && !(s.categories || []).includes(cat)) {
    s.categories = [...s.categories || [], cat].sort();
    await putDoc(ctx.db, ...SETTINGS, strip(s));
  }
}
async function addRule(ctx, { pattern, category, apply }) {
  const p = String(pattern || "").trim().toLowerCase();
  const c = String(category || "").trim();
  if (p.length < 2 || p.length > 60) throw new InvalidError("Rule text: 2 to 60 characters.");
  if (!c || c.length > 40) throw new InvalidError("Pick a category.");
  const s = await getSettings(ctx.db);
  s.categoryRules = { ...s.categoryRules || {}, [p]: c };
  await putDoc(ctx.db, ...SETTINGS, strip(s));
  await addCategory(ctx, c);
  let changed = 0;
  if (apply) {
    const v = await visibility(ctx);
    const rows = await ctx.db.all("SELECT id, description, account, hidden, hidden_by FROM tx WHERE edited = 0 AND category != ?", [c]);
    const mine = (r) => !ctx.me || v.access(r.account) === "full" && (!r.hidden || r.hidden_by === ctx.me.id);
    const ids = rows.filter((r) => mine(r) && ruleMatches(p, r.description)).map((r) => r.id);
    if (ids.length) changed = (await ctx.db.run("UPDATE tx SET category = ? WHERE id IN (SELECT value FROM json_each(?))", [c, JSON.stringify(ids)])).changes;
    if (changed) await snapshot(ctx.db, ctx.today());
  }
  return { rules: s.categoryRules, changed };
}
async function removeRule(ctx, { pattern }) {
  const s = await getSettings(ctx.db);
  const rules = { ...s.categoryRules || {} };
  delete rules[String(pattern || "").toLowerCase()];
  s.categoryRules = rules;
  await putDoc(ctx.db, ...SETTINGS, strip(s));
  return { rules };
}
async function exportAll(ctx) {
  const { links, household, ...all } = await readAll(ctx, { since: "0000-01-01" });
  return { app: "budget", version: 2, exportedAt: (new Date()).toISOString(), by: household?.me?.name || null, ...all };
}
const subKey = async (endpoint) => {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return "sub:" + [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
const scheduleKey = (me) => me ? `schedule:${me.id}` : "schedule";
const getSchedule = async (ctx, me) => await ctx.kv.get(scheduleKey(me), "json") || DEFAULT_SCHEDULE;
async function pushTo(ctx, me, message) {
  const keys = await vapidKeys(ctx.kv);
  const subject = await ctx.kv.get("site") || "mailto:noreply@example.com";
  const results = [];
  for (const sub of await kvRows(ctx, "sub:")) {
    if (me && sub.member !== me.id) continue;
    const status = await sendPush(sub, message, keys, subject).catch(() => 0);
    if (status === 404 || status === 410) await ctx.kv.delete(sub.key);
    results.push(status);
  }
  return results;
}
async function handle(request, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const m = request.method;
  if (m !== "GET" && m !== "HEAD") {
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin && origin !== site(request, ctx.env).origin || request.headers.get("Sec-Fetch-Site") === "cross-site") return bad("Not allowed.", 403);
  }
  try {
    const who = await identify(request, ctx);
    let res;
    if (path.startsWith("/api/auth/")) res = await handleAuth(request, ctx, who);
    else if (!who) res = json({ error: "Sign in first.", signIn: true }, 401);
    else res = await route(request, { ...ctx, me: who.member, via: who.via, cred: who.cred, members: await listMembers(ctx.db) });
    if (who?.renew && !res.headers.has("Set-Cookie")) res.headers.append("Set-Cookie", who.renew);
    return res;
  } catch (e) {
    if (e instanceof InvalidError) return bad(e.message);
    if (e instanceof Forbidden) return bad(e.message, 403);
    console.error(e);
    return bad("Something went wrong on the server.", 500);
  }
}
async function route(request, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const m = request.method;
  if (path === "/api/household" || path.startsWith("/api/household/")) return handleHousehold(request, ctx);
  if (path === "/api/data" && m === "GET") return json(await readAll(ctx));
  if (path === "/api/export" && m === "GET") {
    const res = json(await exportAll(ctx));
    res.headers.set("Content-Disposition", `attachment; filename="budget-backup-${ctx.today()}.json"`);
    return res;
  }
  let r;
  if (r = path.match(/^\/api\/doc\/([a-z]+)(?:\/([a-z0-9-]{1,40}))?$/)) {
    const [, kind, id] = r;
    if (!KINDS[kind] || kind === "settings") return bad("Unknown kind of record.", 404);
    if (m === "POST" && !id) return json(await createDoc(ctx, kind, await body(request)));
    if (m === "PUT" && id) {
      const d = await updateDoc(ctx, kind, id, await body(request));
      return d ? json(d) : bad("Not found.", 404);
    }
    if (m === "DELETE" && id) return await removeDoc(ctx, kind, id) ? json({ ok: true }) : bad("Not found.", 404);
  }
  if (path === "/api/settings" && m === "PUT") {
    const cur = strip(await getSettings(ctx.db));
    const v = await visibility(ctx);
    const input = keepHiddenRefs("settings", await body(request), cur);
    const data = cleanRecord("settings", input, cur, v.refs(["full", "balance"], refValues("settings", cur)), { today: ctx.today() });
    await putDoc(ctx.db, ...SETTINGS, data);
    return json(hideRefs("settings", JSON.parse(JSON.stringify(data)), v.visible));
  }
  if (path === "/api/tx" && m === "POST") return json(await createTx(ctx, await body(request)));
  if (r = path.match(/^\/api\/tx\/([A-Za-z0-9_-]{1,80})$/)) {
    if (m === "PUT") {
      const t = await updateTx(ctx, r[1], await body(request));
      return t ? json(t) : bad("Not found.", 404);
    }
    if (m === "DELETE") {
      const t = await editableTx(ctx, r[1]);
      if (!t) return bad("Not found.", 404);
      if (t.source === "plaid") return bad("Bank transactions can\u2019t be deleted. Set the category to Transfer to leave it out of spending.");
      await ctx.db.run("DELETE FROM tx WHERE id = ?", [r[1]]);
      await snapshot(ctx.db, ctx.today());
      return json({ ok: true });
    }
  }
  if (path === "/api/rules" && m === "POST") return json(await addRule(ctx, await body(request)));
  if (path === "/api/rules" && m === "DELETE") return json(await removeRule(ctx, await body(request)));
  if (path === "/api/push/key") return json({ publicKey: (await vapidKeys(ctx.kv)).publicKey });
  if (path === "/api/plaid/data" && m === "GET") {
    const v = await visibility(ctx);
    return json(await linkInfo(ctx, null, (id) => v.access(id) === "full"));
  }
  if (path.startsWith("/api/plaid/") && m === "POST") {
    const b = await body(request);
    try {
      if (path === "/api/plaid/link-token") return json(await linkToken(ctx, b));
      if (path === "/api/plaid/exchange") return json(await exchange(ctx, b));
      if (path === "/api/plaid/sync") return json(await syncIfDue(ctx, 3e4));
      if (path === "/api/plaid/remove") return json(await removeItem(ctx, b));
      if (path === "/api/plaid/map") {
        const v = await visibility(ctx);
        const canSee = (id) => v.access(id) === "full";
        await setLink(ctx, b, canSee);
        return json(await linkInfo(ctx, null, canSee));
      }
    } catch (e) {
      return json({ error: e.message, code: e.code }, 400);
    }
  }
  const checksKey = `checks:${ctx.me.id}`;
  if (path === "/api/checks" && m === "GET") return json(await ctx.kv.get(checksKey, "json") || {});
  if (path === "/api/checks" && m === "POST") {
    const { date, key, amount, from, to, since, skip, steps } = await body(request);
    const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || "");
    const isId = (v) => v == null || /^[A-Za-z0-9_-]{1,80}$/.test(v);
    const isKey = (v) => /^[a-z0-9:_-]{1,60}$/.test(v || "");
    if (!isDate(date) || !isKey(key) || !isId(from) || !isId(to) || since != null && !isDate(since)) return bad("bad check");
    if (steps != null && !(Array.isArray(steps) && steps.length <= 40 && steps.every((s) => typeof s === "string" && isKey(s)))) return bad("bad check");
    const checks = await ctx.kv.get(checksKey, "json") || {};
    const day = checks[date] ||= {};
    if (key === "skip-extras") {
      if (skip === true) day[key] = { skip: true, on: ctx.today() };
      else delete day[key];
    } else if (typeof amount === "number" && Number.isFinite(amount)) {
      day[key] = { amount, from: from || null, to: to || null, since: since || null, on: ctx.today(), at: (new Date()).toISOString(), ...steps ? { steps: [...new Set(steps)] } : {} };
    } else delete day[key];
    if (!Object.keys(day).length) delete checks[date];
    const cutoff = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    for (const d of Object.keys(checks)) if (d < cutoff) delete checks[d];
    await ctx.kv.put(checksKey, JSON.stringify(checks));
    return json(checks);
  }
  if (path === "/api/follow" && m === "POST") {
    const { plan } = await body(request) || {};
    if (plan !== "plan" && plan !== "full") return bad("bad plan");
    const key = `follow:${ctx.me.id}`;
    if (plan === "full") await ctx.kv.put(key, "full");
    else await ctx.kv.delete(key);
    return json({ follow: plan });
  }
  if (path === "/api/schedule" && m === "GET") return json(await getSchedule(ctx, ctx.me));
  if (path === "/api/schedule" && m === "POST") {
    const schedule = cleanSchedule(await body(request));
    await ctx.kv.put(scheduleKey(ctx.me), JSON.stringify(schedule));
    return json(schedule);
  }
  if (path === "/api/push/subscribe" && m === "POST") {
    const sub = await body(request);
    if (!sub?.endpoint?.startsWith("https://") || !sub.keys?.p256dh || !sub.keys?.auth) return bad("bad subscription");
    await ctx.kv.put(await subKey(sub.endpoint), JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys, member: ctx.me.id }));
    await ctx.kv.put("site", url.origin);
    return json({ ok: true });
  }
  if (path === "/api/push/unsubscribe" && m === "POST") {
    const { endpoint } = await body(request);
    if (endpoint) await ctx.kv.delete(await subKey(endpoint));
    return json({ ok: true });
  }
  if (path === "/api/push/test" && m === "POST") {
    const sch = await getSchedule(ctx, ctx.me);
    const msg = scheduledPush(await loadPlanData(ctx), ctx.today(), "summary", sch.daysAhead, sch.occasions, sch.topics, sch.items);
    const results = await pushTo(ctx, ctx.me, msg || { title: "Budget", body: "Notifications are on. Nothing to report with your current settings.", url: "/" });
    return json({ sent: results.filter((s) => s >= 200 && s < 300).length, results });
  }
  return bad("Not found.", 404);
}
const etDate = (now) => now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const etSlot = (now) => {
  const [h, mm] = now.toLocaleTimeString("en-GB", { timeZone: "America/New_York", hour12: false }).split(":").map(Number);
  return `${String(h % 24).padStart(2, "0")}:${String(mm - mm % 15).padStart(2, "0")}`;
};
async function runScheduled(ctx, now) {
  const slot = etSlot(now);
  const today = etDate(now);
  await syncIfDue(ctx, 14 * 6e4).catch((e) => console.error("sync", e));
  if (slot === "03:00") await ctx.db.run("DELETE FROM kv WHERE exp IS NOT NULL AND exp < ?", [Date.now()]);
  const members = await listMembers(ctx.db);
  for (const me of members.length ? members : [null]) {
    const schedule = await getSchedule(ctx, me);
    const due = schedule.times.filter((t) => t.at === slot);
    if (!due.length) continue;
    const pctx = { ...ctx, me, members, via: "timer" };
    let data = null;
    for (const t of due) {
      const sentKey = `sent:${me ? `${me.id}:` : ""}${today}:${t.at}`;
      if (await ctx.kv.get(sentKey)) continue;
      await ctx.kv.put(sentKey, "1", { expirationTtl: 172800 });
      data ||= await loadPlanData(pctx);
      const firstSlot = schedule.times.find((x) => x.kind !== "update")?.at;
      const message = scheduledPush(data, today, t.kind, schedule.daysAhead, t.at === firstSlot ? schedule.occasions : {}, schedule.topics, schedule.items);
      if (message) await pushTo(pctx, me, message);
    }
  }
  await remindUpdates(ctx, members, today, slot).catch((e) => console.error("update reminders", e));
}
async function remindUpdates(ctx, members, today, slot) {
  if (slot < "08:00" || slot >= "21:00") return;
  const moved = await ctx.db.first("SELECT (SELECT MAX(updated) FROM docs) AS d, (SELECT MAX(updated) FROM tx) AS t");
  const mark = `${today} ${moved?.d} ${moved?.t}`;
  if (await ctx.kv.get("prep:mark") === mark) return;
  const subs = await kvRows(ctx, "sub:");
  for (const me of members.length ? members : [null]) {
    if (!subs.some((x) => !me || x.member === me.id)) continue;
    const schedule = await getSchedule(ctx, me);
    if ((schedule.topics?.prep ?? NOTIFY_TOPICS.prep.on) === false) continue;
    const pctx = { ...ctx, me, members, via: "timer" };
    const key = `prep:${me ? me.id : "all"}`;
    const { message, sent } = updateReminder(toUpdate(await loadPlanData(pctx), today), await ctx.kv.get(key, "json") || {}, today);
    if (message) await pushTo(pctx, me, message);
    await ctx.kv.put(key, JSON.stringify(sent));
  }
  await ctx.kv.put("prep:mark", mark);
}
export {
  applyUpdates,
  handle,
  loadPlanData,
  readAll,
  runScheduled
};
