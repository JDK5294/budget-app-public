import { listDocs, putDoc, getSettings, upsertTxStatements, snapshot, applyPlaid, plaidRow, localDay, rawOf, maskNumbers } from "./db.js";
import { makeCategorizer } from "./categorize.js";
import { addDays, daysBetween } from "../public/lib/plan.js";
const HOSTS = { sandbox: "https://sandbox.plaid.com", production: "https://production.plaid.com" };
const round2 = (n) => Math.round(n * 100) / 100;
class PlaidError extends Error {
  constructor(body, status) {
    super(body?.display_message || body?.error_message || `Plaid error ${status}`);
    this.code = body?.error_code;
    this.status = status;
  }
}
async function plaid(env, path, body) {
  if (!env.PLAID_CLIENT_ID || !env.PLAID_SECRET) throw new Error("Plaid keys are not set. Add PLAID_CLIENT_ID and PLAID_SECRET as secrets.");
  const host = HOSTS[env.PLAID_ENV || "production"] || HOSTS.production;
  const res = await fetch(host + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: env.PLAID_CLIENT_ID, secret: env.PLAID_SECRET, ...body })
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new PlaidError(out, res.status);
  return out;
}
const getItems = async (ctx) => await ctx.kv.get("plaid:items", "json") || [];
const putItems = (ctx, items) => ctx.kv.put("plaid:items", JSON.stringify(items));
const publicItem = (i) => ({ item_id: i.item_id, institution: i.institution, error: i.error, syncedAt: i.syncedAt, bankAt: i.bankAt || null });
const canManage = (ctx, item) => !ctx.me || item.owner === ctx.me.id || !item.owner && ctx.me.role === "owner";
async function myItem(ctx, item_id) {
  const item = (await getItems(ctx)).find((i) => i.item_id === item_id);
  if (!item) throw new Error("Unknown link.");
  if (!canManage(ctx, item)) throw new Error("Only the person who linked this can change it.");
  return item;
}
async function linkToken(ctx, { item_id } = {}) {
  const body = { client_name: "Budget", user: { client_user_id: ctx.me?.id || "household" }, country_codes: ["US"], language: "en" };
  if (ctx.env.PLAID_REDIRECT_URI) body.redirect_uri = ctx.env.PLAID_REDIRECT_URI;
  if (item_id) {
    body.access_token = (await myItem(ctx, item_id)).access_token;
  } else {
    body.products = ["transactions"];
    body.optional_products = ["liabilities"];
    body.transactions = { days_requested: 90 };
  }
  return { link_token: (await plaid(ctx.env, "/link/token/create", body)).link_token };
}
async function exchange(ctx, { public_token, institution }) {
  const out = await plaid(ctx.env, "/item/public_token/exchange", { public_token });
  const items = await getItems(ctx);
  items.push({ item_id: out.item_id, institution: institution?.name || "Bank", access_token: out.access_token, cursor: null, error: null, syncedAt: null, txVersion: 2, owner: ctx.me?.id || null });
  await putItems(ctx, items);
  await syncAll(ctx);
  return { ok: true };
}
async function removeItem(ctx, { item_id }) {
  const item = (await getItems(ctx)).find((i) => i.item_id === item_id);
  if (!item) return { ok: true };
  await myItem(ctx, item_id);
  await forget(ctx, item);
  return { ok: true };
}
async function forgetItemsOf(ctx, memberId) {
  for (const item of await getItems(ctx)) if (item.owner === memberId) await forget(ctx, item);
}
async function forget(ctx, item) {
  const { item_id } = item;
  await plaid(ctx.env, "/item/remove", { access_token: item.access_token }).catch(() => {
  });
  await putItems(ctx, (await getItems(ctx)).filter((i) => i.item_id !== item_id));
  const live = await ctx.kv.get("plaid:live", "json") || { accounts: [], liabilities: {} };
  const ids = live.accounts.filter((a) => a.item_id === item_id).map((a) => a.account_id);
  for (const kind of ["account", "debt"]) {
    for (const d of await listDocs(ctx.db, kind)) if (ids.includes(d.link)) {
      delete d.link;
      await putDoc(ctx.db, kind, d.id, d);
    }
  }
  await ctx.db.run("DELETE FROM tx WHERE account LIKE 'plaid:%' AND ext_acct IN (SELECT value FROM json_each(?))", [JSON.stringify(ids)]);
  live.accounts = live.accounts.filter((a) => a.item_id !== item_id);
  await ctx.kv.put("plaid:live", JSON.stringify(live));
}
const normalize = (t) => ({
  id: t.transaction_id,
  account_id: t.account_id,
  date: t.authorized_date || t.date,
  name: maskNumbers(t.merchant_name || t.name),
  // (never a full account number: see maskNumbers)
  amount: round2(-t.amount),
  // Plaid: positive = money out. Here negative = money out.
  pending: !!t.pending,
  pendingId: t.pending_transaction_id || null,
  category: t.personal_finance_category?.primary || "",
  detailed: t.personal_finance_category?.detailed || ""
});
function dayItHappened(t, own, pending, seen) {
  const near = (d) => !!d && Math.abs(daysBetween(d, t.date)) <= 7;
  if (own) return rawOf(own.raw).bankDate && near(own.date) ? own.date : t.date;
  if (pending && near(pending.date)) return pending.date;
  if (t.amount > 0 && seen?.before && seen.before >= t.date && seen.day > t.date) return addDays(t.date, 1);
  return t.date;
}
async function storedTx(db, ids) {
  const out = {};
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db.all("SELECT id, date, category, edited, hidden, hidden_by, note, raw FROM tx WHERE id IN (SELECT value FROM json_each(?))", [JSON.stringify(ids.slice(i, i + 500))]);
    for (const r of rows) out[r.id] = r;
  }
  return out;
}
async function linkedDocs(ctx) {
  const out = {};
  for (const kind of ["account", "debt"]) for (const d of await listDocs(ctx.db, kind)) if (d.link) out[d.link] = { kind, doc: d };
  return out;
}
async function cutoffs(ctx) {
  const rows = await ctx.db.all("SELECT k, v FROM meta WHERE k LIKE 'cutoff:%'");
  return Object.fromEntries(rows.map((r) => [r.k.slice(7), r.v]));
}
async function syncIfDue(ctx, minGapMs) {
  if (!(await getItems(ctx)).length) return { ok: true, skipped: "nothing linked" };
  const now = Date.now();
  const last = Number(await ctx.kv.get("plaid:lastSync")) || 0;
  if (now - last < minGapMs) return { ok: true, skipped: "just refreshed" };
  const claimed = await ctx.db.run(`INSERT INTO kv (k, v, exp) VALUES ('plaid:running', ?, ?)
    ON CONFLICT (k) DO UPDATE SET v = excluded.v, exp = excluded.exp WHERE kv.exp IS NULL OR kv.exp < ?`, [String(now), now + 12e4, now]);
  if (claimed.changes !== 1) return { ok: true, skipped: "already refreshing" };
  try {
    await ctx.kv.put("plaid:lastSync", String(now), { expirationTtl: 86400 });
    return await syncAll(ctx);
  } finally {
    await ctx.db.run("DELETE FROM kv WHERE k = 'plaid:running' AND v = ?", [String(now)]);
  }
}
async function syncAll(ctx) {
  const today = ctx.today();
  const items = await getItems(ctx);
  const old = await ctx.kv.get("plaid:live", "json") || { accounts: [], liabilities: {} };
  const linked = await linkedDocs(ctx);
  const cut = await cutoffs(ctx);
  let categorizer = null;
  const categorize = () => categorizer ||= (async () => {
    const settings = await getSettings(ctx.db);
    const past = await ctx.db.all("SELECT description, category FROM tx WHERE category != 'Transfer' ORDER BY date");
    return makeCategorizer(settings.categoryRules, past);
  })();
  const got = [];
  const okItems = new Set();
  let txChanged = false;
  await Promise.all(items.map(async (item, n) => {
    try {
      const [acc, status] = await Promise.all([
        plaid(ctx.env, "/accounts/get", { access_token: item.access_token }),
        plaid(ctx.env, "/item/get", { access_token: item.access_token }).then((r) => r.status?.transactions || null).catch(() => null)
      ]);
      const mine = [];
      for (const a of acc.accounts) {
        mine.push({
          account_id: a.account_id,
          item_id: item.item_id,
          institution: item.institution,
          name: maskNumbers(a.official_name || a.name),
          mask: a.mask,
          type: a.type,
          subtype: a.subtype,
          current: a.balances.current,
          available: a.balances.available,
          limit: a.balances.limit
        });
      }
      const cards = {};
      const cardDetails = async () => {
        if (!acc.accounts.some((a) => a.type === "credit" || a.type === "loan")) return;
        try {
          const li = await plaid(ctx.env, "/liabilities/get", { access_token: item.access_token });
          for (const c of li.liabilities?.credit || []) {
            const purchase = (c.aprs || []).find((x) => x.apr_type === "purchase_apr") || (c.aprs || [])[0];
            cards[c.account_id] = {
              apr: purchase ? round2(purchase.apr_percentage) / 100 : null,
              minimum: c.minimum_payment_amount ?? null,
              dueDate: c.next_payment_due_date || null,
              statementBalance: c.last_statement_balance ?? null,
              lastPayment: c.last_payment_date ? { amount: c.last_payment_amount ?? null, date: c.last_payment_date } : null
            };
          }
        } catch (e) {
          if (!["PRODUCTS_NOT_SUPPORTED", "NO_LIABILITY_ACCOUNTS", "PRODUCT_NOT_READY"].includes(e.code)) throw e;
        }
      };
      const newTx = async () => {
        let cursor2 = item.cursor;
        const added2 = [], modified2 = [], removed2 = [];
        for (let page = 0; page < 10; page++) {
          const out = await plaid(ctx.env, "/transactions/sync", { access_token: item.access_token, cursor: cursor2 || void 0, count: 500 });
          added2.push(...out.added.map(normalize));
          modified2.push(...out.modified.map(normalize));
          removed2.push(...out.removed.map((r) => r.transaction_id));
          cursor2 = out.next_cursor;
          if (!out.has_more) break;
        }
        return { cursor: cursor2, added: added2, modified: modified2, removed: removed2 };
      };
      const [, { cursor, added, modified, removed }] = await Promise.all([cardDetails(), newTx()]);
      if (added.length || modified.length || removed.length) {
        const prev = await storedTx(ctx.db, [...added, ...modified].flatMap((t) => [`p-${t.id}`, ...t.pendingId ? [`p-${t.pendingId}`] : []]));
        const cat = await categorize();
        const day = status?.last_successful_update ? localDay(status.last_successful_update) : null;
        const seen = { day: day && day < today ? day : today, before: item.bankAt ? localDay(item.bankAt) : null };
        const rows = [];
        for (const t of [...added, ...modified]) {
          const target = linked[t.account_id]?.doc.id;
          if (target && cut[target] && t.date <= cut[target]) continue;
          const row = plaidRow(t, target, cat);
          const p = t.pendingId && prev[`p-${t.pendingId}`];
          if (p) Object.assign(row, { ...p.edited ? { category: p.category, edited: p.edited } : {}, hidden: p.hidden, hidden_by: p.hidden_by, note: p.note });
          row.date = dayItHappened(t, prev[row.id], p, row.category === "Transfer" ? null : seen);
          if (row.date !== t.date) row.raw = JSON.stringify({ ...rawOf(row.raw), bankDate: t.date });
          rows.push(row);
        }
        await ctx.db.batch([
          ...upsertTxStatements(rows),
          ["DELETE FROM tx WHERE id IN (SELECT 'p-' || value FROM json_each(?))", [JSON.stringify(removed)]]
        ]);
        txChanged = true;
      }
      got[n] = { mine, cards };
      item.cursor = cursor;
      item.error = null;
      item.syncedAt = (new Date()).toISOString();
      if (status?.last_successful_update) item.bankAt = status.last_successful_update;
      okItems.add(item.item_id);
    } catch (e) {
      item.error = { code: e.code || "ERROR", message: e.message };
    }
  }));
  const accounts = got.flatMap((g) => g?.mine || []);
  const liabilities = Object.assign({}, ...got.map((g) => g?.cards || {}));
  const fresh = await getItems(ctx);
  for (const f of fresh) {
    const done = items.find((i) => i.item_id === f.item_id);
    if (done) Object.assign(f, { cursor: done.cursor, error: done.error, syncedAt: done.syncedAt, bankAt: done.bankAt || f.bankAt || null });
  }
  await putItems(ctx, fresh);
  const ids = new Set(items.map((i) => i.item_id));
  const merged = [...accounts, ...old.accounts.filter((a) => ids.has(a.item_id) && !okItems.has(a.item_id))];
  const live = {
    syncedAt: (new Date()).toISOString(),
    accounts: merged,
    liabilities: { ...Object.fromEntries(Object.entries(old.liabilities || {}).filter(([id]) => merged.some((a) => a.account_id === id))), ...liabilities }
  };
  await ctx.kv.put("plaid:live", JSON.stringify(live));
  let docsChanged = false;
  for (const a of accounts) {
    const l = linked[a.account_id];
    if (!l) continue;
    const before = JSON.stringify(l.doc);
    applyPlaid(l.kind, l.doc, a, liabilities[a.account_id], today);
    if (JSON.stringify(l.doc) === before) continue;
    await putDoc(ctx.db, l.kind, l.doc.id, l.doc);
    docsChanged = true;
  }
  if (docsChanged || txChanged || !await ctx.db.first("SELECT 1 AS x FROM history WHERE date = ? AND scope = 'all'", [today])) await snapshot(ctx.db, today);
  return { ok: true, syncedAt: live.syncedAt };
}
async function linkInfo(ctx, docs, canSee = () => true) {
  const items = await getItems(ctx);
  const live = await ctx.kv.get("plaid:live", "json") || { accounts: [] };
  const linked = docs ? Object.fromEntries(docs.filter((x) => x.doc.link).map((x) => [x.doc.link, x])) : await linkedDocs(ctx);
  const mine = new Set(items.filter((i) => canManage(ctx, i)).map((i) => i.item_id));
  const nameOf = (id) => (ctx.members || []).find((m) => m.id === id)?.name || "";
  return {
    items: items.map((i) => mine.has(i.item_id) ? publicItem(i) : { item_id: i.item_id, institution: i.institution, owner: nameOf(i.owner), others: true }),
    syncedAt: live.syncedAt || null,
    accounts: live.accounts.filter((a) => mine.has(a.item_id)).map((a) => {
      const to = linked[a.account_id]?.doc.id || null;
      return { ...a, linkedTo: to && !canSee(to) ? "_hidden" : to };
    })
  };
}
async function setLink(ctx, { account_id, target }, canSee = () => true) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(account_id || "")) throw new Error("Bad account.");
  const known = (await ctx.kv.get("plaid:live", "json") || { accounts: [] }).accounts.find((a) => a.account_id === account_id);
  if (!known) throw new Error("Unknown bank account. Tap Refresh now and try again.");
  await myItem(ctx, known.item_id);
  const all = { account: await listDocs(ctx.db, "account"), debt: await listDocs(ctx.db, "debt") };
  const find = (id) => ["account", "debt"].map((kind) => ({ kind, doc: all[kind].find((d) => d.id === id) })).find((x) => x.doc);
  const to = target ? find(target) : null;
  if (target && (!to || !canSee(target))) throw new Error("Pick an account or debt.");
  for (const kind of ["account", "debt"]) {
    for (const d of all[kind]) {
      if (d.link === account_id && d.id !== target) {
        delete d.link;
        await putDoc(ctx.db, kind, d.id, d);
      }
    }
  }
  if (to) {
    to.doc.link = account_id;
    const live = await ctx.kv.get("plaid:live", "json") || { accounts: [], liabilities: {} };
    const pa = live.accounts.find((a) => a.account_id === account_id);
    if (pa) applyPlaid(to.kind, to.doc, pa, live.liabilities?.[account_id], ctx.today());
    await putDoc(ctx.db, to.kind, to.doc.id, to.doc);
    const cut = (await cutoffs(ctx))[target];
    if (cut) await ctx.db.run("DELETE FROM tx WHERE ext_acct = ? AND source = 'plaid' AND date <= ?", [account_id, cut]);
  }
  await ctx.db.run("UPDATE tx SET account = ? WHERE ext_acct = ? AND source = 'plaid'", [target || `plaid:${account_id}`, account_id]);
  await snapshot(ctx.db, ctx.today());
  return { ok: true };
}
export {
  PlaidError,
  dayItHappened,
  exchange,
  forgetItemsOf,
  linkInfo,
  linkToken,
  removeItem,
  setLink,
  syncAll,
  syncIfDue
};
