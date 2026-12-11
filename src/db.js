import { isAtmFee, makeCategorizer, ruleMatches } from "./categorize.js";
import { assemble, addMonths, addDays } from "../public/lib/plan.js";
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER)",
  `CREATE TABLE IF NOT EXISTS docs (kind TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL DEFAULT 'joint',
    private INTEGER NOT NULL DEFAULT 0, pos INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL, updated TEXT NOT NULL,
    PRIMARY KEY (kind, id))`,
  `CREATE TABLE IF NOT EXISTS tx (id TEXT PRIMARY KEY, account TEXT NOT NULL, date TEXT NOT NULL, description TEXT NOT NULL,
    amount REAL NOT NULL, category TEXT NOT NULL, pending INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0,
    edited INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'manual', ext_acct TEXT, raw TEXT, note TEXT,
    updated TEXT NOT NULL, hidden_by TEXT)`,
  "CREATE INDEX IF NOT EXISTS tx_date ON tx (date)",
  "CREATE INDEX IF NOT EXISTS tx_ext_acct ON tx (ext_acct)",
  `CREATE TABLE IF NOT EXISTS history (date TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'all', debt REAL NOT NULL,
    cash REAL NOT NULL, PRIMARY KEY (date, scope))`
];
function d1(D1) {
  const st = (sql, p = []) => D1.prepare(sql).bind(...p);
  return {
    all: async (sql, p) => (await st(sql, p).all()).results || [],
    first: async (sql, p) => await st(sql, p).first() ?? null,
    run: async (sql, p) => ({ changes: (await st(sql, p).run()).meta?.changes ?? 0 }),
    batch: async (list) => (await D1.batch(list.map(([sql, p]) => st(sql, p)))).map((r) => r.results || [])
  };
}
function sqlite(handle) {
  const run = (sql, p = []) => handle.prepare(sql).all(...p);
  return {
    all: async (sql, p) => run(sql, p),
    first: async (sql, p = []) => handle.prepare(sql).get(...p) ?? null,
    run: async (sql, p = []) => ({ changes: Number(handle.prepare(sql).run(...p).changes) }),
    batch: async (list) => {
      handle.exec("BEGIN");
      try {
        const out = list.map(([sql, p]) => run(sql, p));
        handle.exec("COMMIT");
        return out;
      } catch (e) {
        handle.exec("ROLLBACK");
        throw e;
      }
    }
  };
}
const MIGRATIONS = [
  "ALTER TABLE tx ADD COLUMN hidden_by TEXT",
  // Each card's and loan's balance with the day's point (JSON { id: balance }), so the debt chart can say
  // what moved it.
  "ALTER TABLE history ADD COLUMN parts TEXT"
];
async function migrate(db) {
  const done = Number((await db.first("SELECT v FROM meta WHERE k = 'schema'"))?.v || 1) - 1;
  for (let i = done; i < MIGRATIONS.length; i++) {
    try {
      await db.run(MIGRATIONS[i]);
    } catch (e) {
      if (!/duplicate column/i.test(e.message)) throw e;
    }
    await db.run("INSERT INTO meta (k, v) VALUES ('schema', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", [String(i + 2)]);
  }
}
const ready = new WeakMap();
function ensureSchema(db) {
  if (!ready.has(db)) ready.set(db, db.batch(SCHEMA.map((s) => [s, []])).then(() => migrate(db)).catch((e) => {
    ready.delete(db);
    throw e;
  }));
  return ready.get(db);
}
function sqlKv(db) {
  return {
    async get(k, type) {
      const r = await db.first("SELECT v, exp FROM kv WHERE k = ?", [k]);
      if (!r || r.exp && r.exp < Date.now()) return null;
      return type === "json" ? JSON.parse(r.v) : r.v;
    },
    async put(k, v, opts = {}) {
      const exp = opts.expirationTtl ? Date.now() + opts.expirationTtl * 1e3 : null;
      await db.run(
        "INSERT INTO kv (k, v, exp) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, exp = excluded.exp",
        [k, typeof v === "string" ? v : JSON.stringify(v), exp]
      );
    },
    async delete(k) {
      await db.run("DELETE FROM kv WHERE k = ?", [k]);
    },
    async list({ prefix = "" } = {}) {
      const rows = await db.all("SELECT k FROM kv WHERE substr(k, 1, ?) = ? AND (exp IS NULL OR exp > ?) ORDER BY k", [prefix.length, prefix, Date.now()]);
      return { keys: rows.map((r) => ({ name: r.k })) };
    }
  };
}
const nowIso = () => (new Date()).toISOString();
const round2 = (n) => Math.round(n * 100) / 100;
const maskNumbers = (s) => String(s ?? "").replace(/\d{6,}/g, (d) => `\u2022\u2022${d.slice(-4)}`);
const localDay = (when) => new Date(when).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const parseDoc = (r) => ({ id: r.id, ...JSON.parse(r.data), _owner: r.owner, _private: r.private, _pos: r.pos });
const docData = (d) => {
  const { id, _owner, _private, _pos, ...rest } = d;
  return rest;
};
async function listDocs(db, kind) {
  return (await db.all("SELECT * FROM docs WHERE kind = ? ORDER BY pos, id", [kind])).map(parseDoc);
}
async function getDoc(db, kind, id) {
  const r = await db.first("SELECT * FROM docs WHERE kind = ? AND id = ?", [kind, id]);
  return r ? parseDoc(r) : null;
}
async function putDoc(db, kind, id, data, { pos, owner = "joint", priv = 0 } = {}) {
  const p = pos ?? (await db.first("SELECT COALESCE(MAX(pos), -1) + 1 AS p FROM docs WHERE kind = ?", [kind])).p;
  await db.run(`INSERT INTO docs (kind, id, owner, private, pos, data, updated) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (kind, id) DO UPDATE SET data = excluded.data, updated = excluded.updated`, [kind, id, owner, priv, p, JSON.stringify(docData(data)), nowIso()]);
}
async function setDocAccess(db, kind, id, owner, priv) {
  await db.run("UPDATE docs SET owner = ?, private = ? WHERE kind = ? AND id = ?", [owner, priv, kind, id]);
}
async function deleteDoc(db, kind, id) {
  return (await db.run("DELETE FROM docs WHERE kind = ? AND id = ?", [kind, id])).changes;
}
const SETTINGS = ["settings", "household"];
const getSettings = async (db) => await getDoc(db, ...SETTINGS) || {};
const HIDE_MODES = { 1: "private", 2: "hidden" };
const rawOf = (raw) => {
  try {
    return JSON.parse(raw || "{}") || {};
  } catch {
    return {};
  }
};
const bankDateOf = (raw) => rawOf(raw).bankDate || null;
const txOut = (r) => ({
  id: r.id,
  account: r.account,
  date: r.date,
  description: maskNumbers(r.description),
  amount: r.amount,
  category: r.category,
  pending: !!r.pending,
  edited: !!r.edited,
  source: r.source,
  note: r.note || "",
  hidden: HIDE_MODES[r.hidden] || null,
  hiddenBy: r.hidden ? r.hidden_by || null : null,
  ...bankDateOf(r.raw) ? { bankDate: bankDateOf(r.raw) } : {}
});
const getTx = async (db, id) => {
  const r = await db.first("SELECT * FROM tx WHERE id = ?", [id]);
  return r ? txOut(r) : null;
};
const TX_COLS = ["id", "account", "date", "description", "amount", "category", "pending", "hidden", "edited", "source", "ext_acct", "raw", "note", "updated", "hidden_by"];
function upsertTxSql(rows, { keepUserFields = true } = {}) {
  const sel = TX_COLS.map((c) => `json_extract(value, '$.${c}')`).join(", ");
  const update = keepUserFields ? "account = excluded.account, date = excluded.date, description = excluded.description, amount = excluded.amount, pending = excluded.pending, ext_acct = excluded.ext_acct, raw = excluded.raw, updated = excluded.updated" : TX_COLS.filter((c) => c !== "id").map((c) => `${c} = excluded.${c}`).join(", ");
  const json = JSON.stringify(rows.map((r) => ({
    source: "manual",
    ext_acct: null,
    raw: null,
    note: null,
    updated: nowIso(),
    hidden_by: null,
    ...r,
    pending: r.pending ? 1 : 0,
    hidden: Number(r.hidden) || 0,
    edited: r.edited ? 1 : 0
  })));
  return [`INSERT INTO tx (${TX_COLS.join(", ")}) SELECT ${sel} FROM json_each(?) WHERE 1 ON CONFLICT (id) DO UPDATE SET ${update}`, [json]];
}
function upsertTxStatements(rows, opts) {
  const out = [];
  for (let i = 0; i < rows.length; i += 150) out.push(upsertTxSql(rows.slice(i, i + 150), opts));
  return out;
}
async function snapshot(db, date) {
  const rows = await db.all("SELECT kind, id, owner, private, data FROM docs WHERE kind IN ('account', 'debt', 'member')");
  const members = rows.filter((r) => r.kind === "member").map((r) => r.id);
  const shown = await shownDebtBalances(db, rows, date);
  const recs = rows.filter((r) => r.kind !== "member").map((r) => ({
    id: r.id,
    kind: r.kind,
    owner: r.owner,
    private: r.private,
    balance: (r.kind === "debt" && shown.has(r.id) ? shown.get(r.id) : Number(JSON.parse(r.data).balance)) || 0
  }));
  const sums = (list) => ({
    debt: round2(list.filter((r) => r.kind === "debt").reduce((s, r) => s + r.balance, 0)),
    cash: round2(list.filter((r) => r.kind === "account").reduce((s, r) => s + r.balance, 0)),
    parts: JSON.stringify(Object.fromEntries(list.filter((r) => r.kind === "debt").map((r) => [r.id, round2(r.balance)])))
  });
  const points = [{ scope: "all", ...sums(recs) }];
  for (const v of members) {
    const seen = recs.filter((r) => r.private !== 1 || r.owner === v);
    points.push({ scope: `${v}:all`, ...sums(seen) });
    for (const x of members) points.push({ scope: `${v}:${x}`, ...sums(seen.filter((r) => r.owner === x || r.owner === "joint")) });
  }
  await db.run(
    `INSERT INTO history (date, scope, debt, cash, parts) SELECT ?, json_extract(value, '$.scope'), json_extract(value, '$.debt'),
    json_extract(value, '$.cash'), json_extract(value, '$.parts') FROM json_each(?) WHERE 1
    ON CONFLICT (date, scope) DO UPDATE SET debt = excluded.debt, cash = excluded.cash, parts = excluded.parts`,
    [date, JSON.stringify(points)]
  );
}
async function shownDebtBalances(db, rows, date) {
  const debts = rows.filter((r) => r.kind === "debt").map((r) => ({ id: r.id, ...JSON.parse(r.data) }));
  if (!debts.some((d) => !d.link && d.balanceAsOf)) return new Map();
  const more = await db.all("SELECT kind, id, data FROM docs WHERE kind IN ('bill', 'income', 'settings')");
  const of = (kind) => more.filter((r) => r.kind === kind).map((r) => ({ id: r.id, ...JSON.parse(r.data) }));
  const tx = await db.all("SELECT * FROM tx WHERE date >= ? AND account NOT LIKE 'plaid:%'", [`${addMonths(date.slice(0, 7), -13)}-01`]);
  try {
    const data = assemble({
      today: date,
      settings: of("settings").find((x) => x.id === "household") || {},
      incomes: of("income"),
      accounts: rows.filter((r) => r.kind === "account").map((r) => ({ id: r.id, ...JSON.parse(r.data) })),
      debts,
      bills: of("bill"),
      transactions: tx.map(txOut)
    });
    return new Map(data.debts.map((d) => [d.id, d.balance]));
  } catch (e) {
    console.error("history: shown balances not worked out:", e.message);
    return new Map();
  }
}
async function importOnce(db, { seed, legacyKv, today, categorize }) {
  if (await db.first("SELECT v FROM meta WHERE k = 'imported'")) return false;
  const docs = [];
  const add = (kind, id, data, pos) => docs.push({ kind, id, pos: pos ?? docs.filter((d) => d.kind === kind).length, data: JSON.stringify(data) });
  const tx = [];
  const history = new Map();
  const meta = [];
  if (seed) {
    const { accounts, openItems, asOf, everyday, envelopes, ...settings } = seed.profile;
    const cats = new Set([...seed.profile.everydayCategories || [], ...seed.transactions.map((t) => t.category), ...seed.bills.map((b) => b.category)]);
    add(...SETTINGS, { ...settings, categories: [...cats].filter(Boolean).sort() });
    accounts.forEach((a, i) => {
      const { id, ...rest } = a;
      add("account", id, rest, i);
    });
    (openItems || []).forEach((n, i) => add("note", `n${i + 1}`, { text: n.text, done: !!n.done }, i));
    const aprOf = Object.fromEntries(seed.debts.map((d) => [d.id, d.apr || 0]));
    seed.debts.forEach((d, i) => {
      const { id, payBeforeApr, ...rest } = d;
      if (payBeforeApr != null) {
        const beat = seed.debts.filter((x) => x.id !== id && (aprOf[x.id] || 0) < payBeforeApr).sort((a, b) => b.apr - a.apr)[0];
        if (beat) rest.payBefore = beat.id;
      }
      add("debt", id, rest, i);
    });
    seed.bills.forEach((b, i) => {
      const { id, ...rest } = b;
      add("bill", id, rest, i);
    });
    const refByName = (s) => {
      const t = String(s || "").toLowerCase();
      if (!t) return null;
      const d = seed.debts.find((x) => t.includes(x.name.toLowerCase()) || x.name.toLowerCase().includes(t));
      return d ? d.id : null;
    };
    (seed.subscriptions || []).forEach((s, i) => add("sub", `sub-${i + 1}`, { ...s, chargedTo: refByName(s.chargedTo), moveTo: refByName(s.moveTo) }, i));
    Object.entries(seed.utilities || {}).forEach(([id, u], i) => add("utility", id, u, i));
    seed.transactions.forEach((t, i) => tx.push({
      id: `imp-${String(i).padStart(5, "0")}`,
      account: t.account,
      date: t.date,
      description: t.description,
      amount: t.amount,
      category: t.category,
      source: "import"
    }));
    for (const h of seed.history) history.set(h.date, h);
    const last = {};
    for (const t of seed.transactions) if (!last[t.account] || t.date > last[t.account]) last[t.account] = t.date;
    for (const [acct, d] of Object.entries(last)) meta.push([`cutoff:${acct}`, d]);
  } else {
    add(...SETTINGS, defaultSettings());
  }
  const kvRows = [];
  if (legacyKv) {
    for (const key of ["schedule", "checks", "vapid", "site", "plaid:items"]) {
      const v = await legacyKv.get(key);
      if (v != null) kvRows.push({ k: key, v });
    }
    for (const { name } of (await legacyKv.list({ prefix: "sub:" })).keys || []) {
      const v = await legacyKv.get(name);
      if (v != null) kvRows.push({ k: name, v });
    }
    const map = await legacyKv.get("plaid:map", "json") || {};
    const live = await legacyKv.get("plaid:live", "json") || null;
    if (live) kvRows.push({ k: "plaid:live", v: JSON.stringify(live) });
    const syncedDate = live?.syncedAt ? localDay(live.syncedAt) : today;
    for (const [account_id, target] of Object.entries(map)) {
      const doc = docs.find((d) => (d.kind === "account" || d.kind === "debt") && d.id === target);
      if (!doc) continue;
      const data = JSON.parse(doc.data);
      data.link = account_id;
      const pa = live?.accounts?.find((a) => a.account_id === account_id);
      if (pa) applyPlaid(doc.kind, data, pa, live.liabilities?.[account_id], syncedDate);
      doc.data = JSON.stringify(data);
    }
    const cutoff = Object.fromEntries(meta.filter(([k]) => k.startsWith("cutoff:")).map(([k, v]) => [k.slice(7), v]));
    const items = await legacyKv.get("plaid:items", "json") || [];
    for (const item of items) {
      const store = await legacyKv.get(`plaid:tx:${item.item_id}`, "json") || {};
      for (const t of Object.values(store)) {
        const target = map[t.account_id];
        if (target && cutoff[target] && t.date <= cutoff[target]) continue;
        tx.push(plaidRow(t, target, categorize));
      }
    }
    for (const [date, h] of Object.entries(await legacyKv.get("plaid:history", "json") || {})) {
      if (!history.has(date)) history.set(date, { date, ...h });
    }
  }
  const now = nowIso();
  try {
    await db.batch([
      ["INSERT INTO meta (k, v) VALUES ('imported', ?)", [now]],
      ["INSERT INTO meta (k, v) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)", [JSON.stringify(meta)]],
      [`INSERT INTO docs (kind, id, pos, data, updated) SELECT json_extract(value, '$.kind'), json_extract(value, '$.id'),
        json_extract(value, '$.pos'), json_extract(value, '$.data'), ? FROM json_each(?)`, [now, JSON.stringify(docs)]],
      ...upsertTxStatements(tx),
      [`INSERT INTO history (date, scope, debt, cash) SELECT json_extract(value, '$.date'), 'all', json_extract(value, '$.debt'),
        json_extract(value, '$.cash') FROM json_each(?)`, [JSON.stringify([...history.values()])]],
      ["INSERT INTO kv (k, v) SELECT json_extract(value, '$.k'), json_extract(value, '$.v') FROM json_each(?)", [JSON.stringify(kvRows)]]
    ]);
  } catch (e) {
    if (await db.first("SELECT v FROM meta WHERE k = 'imported'")) return false;
    throw e;
  }
  return true;
}
async function upgradeData(db) {
  let changed = false;
  const estimated = await db.all("SELECT id, data FROM docs WHERE kind = 'debt' AND json_extract(data, '$.autoBalance') IS NOT NULL");
  if (estimated.length) {
    await db.batch(estimated.map((r) => {
      const { autoBalance, lastActual, ...d } = JSON.parse(r.data);
      if (lastActual && !d.link) Object.assign(d, { balance: lastActual.balance, balanceAsOf: lastActual.date });
      return ["UPDATE docs SET data = ?, updated = ? WHERE kind = 'debt' AND id = ?", [JSON.stringify(d), nowIso(), r.id]];
    }));
    changed = true;
  }
  const ran = new Set((await db.all("SELECT k FROM meta")).map((r) => r.k));
  if (!ran.has("incomes")) {
    const s = await getSettings(db);
    const owner = (await db.first("SELECT id FROM docs WHERE kind = 'member' AND json_extract(data, '$.role') = 'owner'"))?.id || "joint";
    const steps = [["INSERT INTO meta (k, v) VALUES ('incomes', ?) ON CONFLICT (k) DO NOTHING", [nowIso()]]];
    if (s.pay) {
      const { amount = 0, frequency = "weekly", weekday = "Friday", firstPayDate = null, account = null, firstPayAmount } = s.pay;
      if (amount > 0) {
        const pay = { name: "Paycheck", amount, frequency, weekday, days: [], firstPayDate, account, ...firstPayAmount ? { firstPayAmount } : {} };
        steps.push([`INSERT INTO docs (kind, id, owner, private, pos, data, updated) VALUES ('income', 'paycheck', ?, 0, 0, ?, ?)
          ON CONFLICT (kind, id) DO NOTHING`, [owner, JSON.stringify(pay), nowIso()]]);
      }
      const { pay: _, id, _owner, _private, _pos, ...rest } = s;
      steps.push(["UPDATE docs SET data = ?, updated = ? WHERE kind = 'settings' AND id = 'household'", [JSON.stringify(rest), nowIso()]]);
    }
    await db.batch(steps);
  }
  if (!ran.has("shown-balances")) {
    await db.run("INSERT INTO meta (k, v) VALUES ('shown-balances', ?) ON CONFLICT (k) DO NOTHING", [nowIso()]);
    changed = true;
  }
  if (!ran.has("atm-fees")) {
    const ids = (await db.all("SELECT id, description FROM tx WHERE category = 'Fees' AND edited = 0")).filter((r) => isAtmFee(r.description)).map((r) => r.id);
    await db.batch([
      ["INSERT INTO meta (k, v) VALUES ('atm-fees', ?) ON CONFLICT (k) DO NOTHING", [nowIso()]],
      ...ids.length ? [["UPDATE tx SET category = 'Cash', updated = ? WHERE id IN (SELECT value FROM json_each(?)) AND category = 'Fees' AND edited = 0", [nowIso(), JSON.stringify(ids)]]] : []
    ]);
  }
  if (!ran.has("masked-numbers")) {
    const rows = await db.all("SELECT id, description FROM tx WHERE description GLOB '*[0-9][0-9][0-9][0-9][0-9][0-9]*'");
    const fixes = rows.map((r) => [r.id, maskNumbers(r.description)]).filter(([, d], i) => d !== rows[i].description);
    const live = await db.first("SELECT v FROM kv WHERE k = 'plaid:live'");
    const liveData = live ? JSON.parse(live.v) : null;
    for (const a of liveData?.accounts || []) a.name = maskNumbers(a.name);
    await db.batch([
      ["INSERT INTO meta (k, v) VALUES ('masked-numbers', ?) ON CONFLICT (k) DO NOTHING", [nowIso()]],
      ...fixes.length ? [[`UPDATE tx SET description = (SELECT json_extract(value, '$[1]') FROM json_each(?1) WHERE json_extract(value, '$[0]') = tx.id)
        WHERE id IN (SELECT json_extract(value, '$[0]') FROM json_each(?1))`, [JSON.stringify(fixes)]]] : [],
      ...liveData ? [["UPDATE kv SET v = ? WHERE k = 'plaid:live'", [JSON.stringify(liveData)]]] : []
    ]);
  }
  if (!ran.has("posted-categories")) {
    const trusted = await db.all("SELECT description, category FROM tx WHERE (edited = 1 OR source != 'plaid') AND category != 'Transfer' ORDER BY date");
    const file = makeCategorizer((await getSettings(db)).categoryRules, trusted);
    const rows = await db.all("SELECT id, description, category, raw FROM tx WHERE source = 'plaid' AND edited = 0 AND pending = 0 AND category IN ('Shopping', 'Transfer')");
    const fixes = rows.flatMap((r) => {
      const raw = rawOf(r.raw);
      const c = raw.category ? file({ name: r.description, category: raw.category, detailed: raw.detailed }) : r.category;
      return c !== r.category ? [[r.id, c]] : [];
    });
    await db.batch([
      ["INSERT INTO meta (k, v) VALUES ('posted-categories', ?) ON CONFLICT (k) DO NOTHING", [nowIso()]],
      // (One statement: a host can limit how many run at once.)
      ...fixes.length ? [[`UPDATE tx SET category = (SELECT json_extract(value, '$[1]') FROM json_each(?1) WHERE json_extract(value, '$[0]') = tx.id)
        WHERE edited = 0 AND id IN (SELECT json_extract(value, '$[0]') FROM json_each(?1))`, [JSON.stringify(fixes)]]] : []
    ]);
  }
  if (!ran.has("rule-word-starts")) {
    const s = await getSettings(db);
    const rules = Object.entries(s.categoryRules || {}).map(([p, c]) => [p.toLowerCase(), c]).sort((a, b) => b[0].length - a[0].length);
    const fixes = [];
    if (rules.length) {
      const trusted = await db.all("SELECT description, category FROM tx WHERE (edited = 1 OR source != 'plaid') AND category != 'Transfer' ORDER BY date");
      const file = makeCategorizer(s.categoryRules, trusted);
      for (const r of await db.all("SELECT id, description, category, raw FROM tx WHERE source = 'plaid' AND edited = 0")) {
        const text = String(r.description || "").toLowerCase();
        const was = rules.find(([p]) => text.includes(p));
        const raw = rawOf(r.raw);
        if (!was || was[1] !== r.category || ruleMatches(was[0], text) || !raw.category) continue;
        const c = file({ name: r.description, category: raw.category, detailed: raw.detailed });
        if (c !== r.category) fixes.push([r.id, c]);
      }
    }
    await db.batch([
      ["INSERT INTO meta (k, v) VALUES ('rule-word-starts', ?) ON CONFLICT (k) DO NOTHING", [nowIso()]],
      ...fixes.length ? [[`UPDATE tx SET category = (SELECT json_extract(value, '$[1]') FROM json_each(?1) WHERE json_extract(value, '$[0]') = tx.id)
        WHERE edited = 0 AND id IN (SELECT json_extract(value, '$[0]') FROM json_each(?1))`, [JSON.stringify(fixes)]]] : []
    ]);
  }
  if (!ran.has("deposit-days")) {
    const rows = await db.all("SELECT id, date, raw, updated FROM tx WHERE source = 'plaid' AND amount > 0 AND edited = 0 AND category != 'Transfer' AND date >= date('now', '-45 days')");
    const moved = rows.filter((r) => localDay(r.updated) === addDays(r.date, 1) && !rawOf(r.raw).bankDate);
    await db.batch([
      ["INSERT INTO meta (k, v) VALUES ('deposit-days', ?) ON CONFLICT (k) DO NOTHING", [nowIso()]],
      ...moved.map((r) => ["UPDATE tx SET date = ?, raw = ? WHERE id = ?", [localDay(r.updated), JSON.stringify({ ...rawOf(r.raw), bankDate: r.date }), r.id]])
    ]);
  }
  return changed;
}
function defaultSettings() {
  return {
    money: "pooled",
    split: "equal",
    weeklyEveryday: 0,
    everydayAccount: null,
    everydayCategories: ["Groceries and household", "Dining out", "Gas stations", "Shopping", "Personal care", "Home improvement", "Auto", "Cash", "Other"],
    categories: ["Groceries and household", "Dining out", "Gas stations", "Shopping", "Personal care", "Home improvement", "Auto", "Cash", "Other", "Utilities", "Subscriptions", "Insurance", "Debt payment", "Income", "Transfer", "Fees", "Occasions"],
    categoryRules: {},
    roundTo: 10,
    emergencyFund: { target: 1e3, floor: 500, maxPerPayday: 250, account: null, buffer: { amount: 0, account: null } },
    rules: [],
    notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" }
  };
}
function applyPlaid(kind, data, pa, liability, date) {
  if (kind === "account") {
    const bal = pa.available ?? pa.current;
    if (bal != null) {
      data.balance = round2(bal);
      data.asOf = date;
    }
    const held = pa.type === "depository" && pa.available != null && pa.current != null ? round2(pa.current - pa.available) : 0;
    if (held > 0) data.held = held;
    else delete data.held;
  } else {
    if (pa.current != null) {
      data.balance = round2(pa.current);
      data.balanceAsOf = date;
    }
    if (pa.limit) data.limit = pa.limit;
    const li = liability || {};
    if (li.apr) {
      data.apr = li.apr;
      data.aprSource = "actual";
    }
    if (li.minimum != null) data.minimum = li.minimum;
    if (li.dueDate) {
      data.dueDay = Number(li.dueDate.slice(8));
      data.dueDayEstimated = false;
      data.nextDueDate = li.dueDate;
    }
    if (li.statementBalance != null) data.statementBalance = li.statementBalance;
    if (li.lastPayment?.date) data.lastPayment = li.lastPayment;
  }
  data.liveAt = date;
}
function plaidRow(t, target, categorize) {
  return {
    id: `p-${t.id}`,
    account: target || `plaid:${t.account_id}`,
    date: t.date,
    description: t.name,
    amount: t.amount,
    category: categorize ? categorize(t) : "Other",
    pending: !!t.pending,
    source: "plaid",
    ext_acct: t.account_id,
    raw: JSON.stringify({ category: t.category || "", detailed: t.detailed || "" })
  };
}
export {
  HIDE_MODES,
  SCHEMA,
  SETTINGS,
  applyPlaid,
  d1,
  defaultSettings,
  deleteDoc,
  ensureSchema,
  getDoc,
  getSettings,
  getTx,
  importOnce,
  listDocs,
  localDay,
  maskNumbers,
  plaidRow,
  putDoc,
  rawOf,
  setDocAccess,
  snapshot,
  sqlKv,
  sqlite,
  txOut,
  upgradeData,
  upsertTxSql,
  upsertTxStatements
};
