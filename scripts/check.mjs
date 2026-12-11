// Checks for the whole app: `npm run check`, before every commit.
//
// It runs the server's routes against an in-memory SQLite database (node:sqlite,
// Node 22.13 or newer), with Plaid faked and passkeys signed by a fake
// authenticator, and the budget math on small households built inline. First it
// checks that the page's own scripts parse, since nothing else loads them.
//
// The household it imports is the made-up one from examples/make-demo.mjs, as
// of 2026-10-30, and it applies examples/updates.example.js. Every name, amount
// and account number here is made up. Each section() names what it covers; a
// failure prints the section it was in.
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { sqlite, sqlKv, ensureSchema, importOnce, upgradeData, getDoc, getTx, putDoc, upsertTxSql, snapshot, SCHEMA, localDay, applyPlaid } from "../src/db.js";
import { handle, runScheduled, loadPlanData, applyUpdates, readAll } from "../src/api.js";
import { syncAll, dayItHappened } from "../src/plaid.js";
import UPDATES from "../src/updates.js";
import EXAMPLE_UPDATES from "../examples/updates.example.js";
import { makeCategorizer } from "../src/categorize.js";
import { cleanRecord } from "../public/lib/schema.js";
import { demoFiles } from "../examples/make-demo.mjs";
import { chartWindow } from "../public/lib/charts.js";
import {
  loadSeed,
  assemble,
  budget,
  totals,
  payoffPlan,
  paydayPlan,
  cashEvents,
  cashOutlook,
  cashPlanDaily,
  debtPlanDaily,
  unexpectedThisWeek,
  reminders,
  reminderPush,
  reminderText,
  money,
  monthLabel,
  addDays,
  toUpdate,
  updateReminder,
  debtMoves,
  DEFAULT_SCHEDULE,
  paychecks,
  monthlyIncome,
  shareOf,
  personData,
  compareMoney,
  planFor,
  weekStartOf,
  spendingWeek,
  withActualPay,
  withActualBills,
  withDoneSteps,
  withOwnTransfers,
  withMoneySent,
  PENDING_BUY,
  nextOccurrence,
  fullPayData,
  planAhead,
  payoffOrder,
  monthByMonth,
  stepKeys
} from "../public/lib/plan.js";
const root = new URL("../public/", import.meta.url);
const settled = (d) => {
  const p2 = paydayPlan(d, d.profile.asOf, 1).paydays[0];
  return p2?.wentBy ? { ...d, checks: { ...d.checks || {}, [p2.date]: { ...d.checks?.[p2.date] || {}, ...Object.fromEntries(stepKeys(p2).map((k) => [k, { amount: 1, on: p2.date }])) } } } : d;
};
for (const f of ["app.js", "sw.js", "lib/signin.js", "lib/forms.js", "lib/charts.js"]) {
  try {
    execFileSync(process.execPath, ["--check", fileURLToPath(new URL(f, root))], { stdio: "pipe" });
  } catch (e) {
    assert.fail(`public/${f} doesn’t parse:
${String(e.stderr || e.message).trim()}`);
  }
}
let current = "Setup";
const section = (name) => {
  current = name;
};
process.on("exit", (code) => {
  if (code) console.error(`
Failed in: ${current}`);
});
const TODAY = "2026-10-30";
const demo = demoFiles(TODAY);
const seed = await loadSeed(async (p2) => demo[p2.slice("data/".length)]);
seed.transactions = seed.transactions.filter((t2) => t2.date < TODAY);
seed.debts.find((d) => d.id === "car").payBeforeApr = 0.26;
const vapidJwk = await crypto.subtle.exportKey("jwk", (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])).privateKey);
const b64u = (bytes) => Buffer.from(bytes).toString("base64url");
const uaKey = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const device = { endpoint: "https://push.example/1", keys: { p256dh: b64u(new Uint8Array(await crypto.subtle.exportKey("raw", uaKey.publicKey))), auth: b64u(crypto.getRandomValues(new Uint8Array(16))) } };
const legacy = new Map(Object.entries({
  schedule: JSON.stringify({ times: [{ at: "14:00", kind: "summary" }], daysAhead: 3, occasions: {}, topics: {}, items: {} }),
  vapid: JSON.stringify(vapidJwk),
  "sub:abc": JSON.stringify(device),
  "plaid:items": JSON.stringify([{ item_id: "item-1", institution: "Example Bank", access_token: "access-secret", cursor: "c0", error: null, syncedAt: null, txVersion: 2 }]),
  "plaid:map": JSON.stringify({ "acc-chk": "checking" }),
  "plaid:live": JSON.stringify({ syncedAt: `${TODAY}T15:00:00Z`, accounts: [{ account_id: "acc-chk", item_id: "item-1", name: "Checking", mask: "1111", type: "depository", current: 700, available: 650.41 }], liabilities: {} }),
  "plaid:tx:item-1": JSON.stringify({
    // Enough rows to need several insert statements.
    ...Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`bulk${i}`, { id: `bulk${i}`, account_id: "acc-card-old", date: "2026-10-01", name: `Shop ${i}`, amount: -1, pending: false, category: "GENERAL_MERCHANDISE" }])),
    old: { id: "old", account_id: "acc-chk", date: "2026-10-20", name: "Fuel Stop", amount: -10, pending: false, category: "TRANSPORTATION", detailed: "TRANSPORTATION_GAS" },
    new: { id: "new", account_id: "acc-chk", date: `${TODAY}`, name: "Fuel Stop", amount: -45.2, pending: true, category: "TRANSPORTATION", detailed: "TRANSPORTATION_GAS" }
  })
}));
const legacyKv = { get: async (k, t2) => {
  const v = legacy.get(k);
  return v == null ? null : t2 === "json" ? JSON.parse(v) : v;
}, list: async ({ prefix }) => ({ keys: [...legacy.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }) };
section("Older databases get schema changes");
{
  const old = new DatabaseSync(":memory:");
  for (const sql of SCHEMA) old.exec(sql.replace(", hidden_by TEXT)", ")"));
  assert.ok(!old.prepare("PRAGMA table_info(tx)").all().some((c) => c.name === "hidden_by"));
  const odb = sqlite(old);
  await ensureSchema(odb);
  assert.ok(old.prepare("PRAGMA table_info(tx)").all().some((c) => c.name === "hidden_by"), "older databases get the hidden_by column");
  assert.ok(old.prepare("PRAGMA table_info(history)").all().some((c) => c.name === "parts"), "and the history’s per-card balances");
  assert.equal((await odb.first("SELECT v FROM meta WHERE k = 'schema'")).v, "3");
  const again = sqlite(old);
  await ensureSchema(again);
}
const db = sqlite(new DatabaseSync(":memory:"));
await ensureSchema(db);
const imported = await importOnce(db, { seed, legacyKv, today: TODAY, categorize: makeCategorizer(seed?.profile?.categoryRules || {}, seed?.transactions || []) });
await upgradeData(db);
assert.equal(imported, true, "first import runs");
assert.equal(await importOnce(db, { seed, legacyKv, today: TODAY }), false, "second import does nothing");
const ctx = { db, kv: sqlKv(db), env: { PLAID_CLIENT_ID: "id", PLAID_SECRET: "secret", PLAID_ENV: "sandbox" }, today: () => TODAY, defer: () => {
}, devEmail: "owner@example.com" };
const call = async (method, path, body) => {
  const res = await handle(new Request(`http://local${path}`, { method, body: body === void 0 ? void 0 : JSON.stringify(body) }), ctx);
  return { status: res.status, body: await res.json() };
};
const ok = async (...a) => {
  const r2 = await call(...a);
  assert.ok(r2.status < 300, `${a[0]} ${a[1]} -> ${r2.status} ${JSON.stringify(r2.body)}`);
  return r2.body;
};
section("Importing changes no numbers");
if (seed) {
  const fresh = sqlite(new DatabaseSync(":memory:"));
  await ensureSchema(fresh);
  await importOnce(fresh, { seed, today: TODAY });
  await upgradeData(fresh);
  const fctx = { db: fresh, kv: sqlKv(fresh), env: {}, today: () => TODAY, defer: () => {
  }, devEmail: "owner@example.com" };
  const res = await handle(new Request("http://local/api/data"), fctx);
  const after = assemble(await res.json());
  const before = withActualBills(withActualPay({ ...seed, profile: seed.profile }));
  const sum = (d) => {
    const pl = payoffPlan(d);
    const pds = paydayPlan(d, TODAY, 12).paydays.map((x) => [x.date, x.extras.map((e) => `${e.id}:${e.amount}`).join(","), x.ef, x.keep.total]);
    return JSON.stringify({ b: budget(d), t: totals(d.debts), free: pl.debtFree, interest: pl.totalInterest, order: pl.order.map((o3) => o3.id), pds });
  };
  assert.equal(sum(after), sum(before), "budget, payoff plan and the next 12 paydays are identical after the import");
}
section("The import landed everything");
let p = await ok("GET", "/api/data");
const ownerOfAll = p.household.me;
assert.equal(ownerOfAll.role, "owner");
assert.deepEqual((await ctx.kv.get(`schedule:${ownerOfAll.id}`, "json")).times, [{ at: "14:00", kind: "summary" }], "notification times carried over");
assert.equal((await ctx.kv.get("sub:abc", "json")).member, ownerOfAll.id, "the push device is the owner’s");
assert.equal((await ctx.kv.get("plaid:items", "json"))[0].owner, ownerOfAll.id, "and so are the bank links");
assert.ok(p.accounts.every((a) => a._owner === ownerOfAll.id) && p.bills.every((b2) => b2._owner === "joint"), "accounts are theirs, bills joint");
if (seed) {
  assert.equal(p.incomes.length, 1, "the paycheck setting became a pay record");
  assert.equal(p.incomes[0].amount, seed.profile.pay.amount);
  assert.equal(p.incomes[0].weekday, seed.profile.pay.weekday);
  assert.equal(p.incomes[0]._owner, ownerOfAll.id, "and it’s the owner’s");
  assert.equal(p.settings.pay, void 0);
  await upgradeData(db);
  assert.equal((await ok("GET", "/api/data")).incomes.length, 1, "the change only happens once");
}
if (seed) {
  assert.equal(p.debts.length, seed.debts.length);
  assert.equal(p.bills.length, seed.bills.length);
  assert.equal(p.accounts.length, seed.profile.accounts.length);
  assert.equal(p.notes.length, seed.profile.openItems.length);
  const main = p.accounts.find((a) => a.id === "checking");
  assert.equal(main.link, "acc-chk", "link carried over");
  assert.equal(main.balance, 650.41, "linked balance laid on");
  assert.ok(p.transactions.some((t2) => t2.id === "p-new" && t2.category === "Gas stations"), "bank transaction after the cutoff imported and categorized");
  assert.ok(!p.transactions.some((t2) => t2.id === "p-old"), "bank transaction on or before the import cutoff skipped");
  assert.equal(p.debts.find((d) => d.id === "car")?.payBefore, "visa", "payBeforeApr converted");
  assert.equal(await ctx.kv.get("plaid:items", "json").then((x) => x[0].access_token), "access-secret");
  assert.equal((await db.first("SELECT COUNT(*) AS n FROM tx WHERE ext_acct = 'acc-card-old'")).n, 400, "large imports go in several pieces, all of them");
  assert.ok((await ctx.kv.list({ prefix: "sub:" })).keys.length === 1, "push device kept");
}
assert.ok(!JSON.stringify(p).includes("access-secret"), "/api/data never includes bank tokens");
section("Editing records");
const debt = await ok("POST", "/api/doc/debt", { name: "Test card", balance: 500, apr: 0.25, payment: 25, dueDay: 12, paidFrom: p.accounts[0].id });
assert.equal(debt.start.balance, 500, "new debt gets a starting balance");
assert.equal((await call("POST", "/api/doc/debt", { name: "Bad", balance: 5, apr: 2 })).status, 400, "APR over 100% refused");
assert.equal((await call("POST", "/api/doc/debt", { name: "Bad", balance: 5, paidFrom: "nope" })).status, 400, "unknown account refused");
assert.equal((await call("POST", "/api/doc/bill", { name: "Yearly", amount: 100, everyMonths: 12, dueDays: "5" })).status, 400, "non-monthly bill needs a next due date");
assert.equal((await call("POST", "/api/doc/bill", { name: "Yearly", amount: 100, everyMonths: 12, dueDays: "30", nextDue: "2027-02-30" })).status, 400, "Feb 30 isn’t a date");
const bill = await ok("POST", "/api/doc/bill", { name: "Yearly thing", amount: 120, everyMonths: 12, nextDue: "2027-06-05", dueDays: "5", category: "Insurance" });
assert.deepEqual(bill.dueDays, [5]);
const upd = await ok("PUT", `/api/doc/debt/${debt.id}`, { balance: 450, notes: "paid some" });
assert.equal(upd.balance, 450);
assert.equal(upd.apr, 0.25, "fields not sent are kept");
assert.equal(upd.start.balance, 500, "starting balance is never edited");
if (seed) assert.equal((await call("DELETE", "/api/doc/account/checking")).status, 400, "an account in use can’t be deleted");
await ok("DELETE", `/api/doc/debt/${debt.id}`);
await ok("DELETE", `/api/doc/bill/${bill.id}`);
const note = await ok("POST", "/api/doc/note", { text: "Call the bank" });
await ok("PUT", `/api/doc/note/${note.id}`, { done: true });
assert.equal((await call("POST", "/api/doc/settings", {})).status, 404);
const settings = await ok("PUT", "/api/settings", { weeklyEveryday: 450 });
assert.equal(settings.weeklyEveryday, 450);
assert.ok(settings.emergencyFund && settings.roundTo && !settings.pay, "other settings kept (pay is its own records now)");
await ok("PUT", "/api/settings", { weeklyEveryday: seed?.profile?.weeklyEveryday ?? 0 });
assert.deepEqual((await ok("PUT", "/api/settings", { notBills: ["video streaming"] })).notBills, ["video streaming"], "a found charge can be marked not a bill");
assert.deepEqual((await ok("GET", "/api/data")).settings.notBills, ["video streaming"]);
await ok("PUT", "/api/settings", { notBills: [] });
section("Pay records");
assert.equal((await call("POST", "/api/doc/income", { name: "Side job", amount: 300, frequency: "biweekly", weekday: "Friday" })).status, 400, "every 2 weeks needs a first payday");
assert.equal((await call("POST", "/api/doc/income", { name: "Side job", amount: 300, frequency: "semimonthly", days: "15" })).status, 400, "twice a month needs two days");
assert.equal((await call("POST", "/api/doc/income", { name: "Side job", amount: 300, _private: 1 })).status, 400, "pay can’t be private");
const side = await ok("POST", "/api/doc/income", { name: "Side job", amount: 300, frequency: "monthly", days: "last", account: p.accounts[0].id });
assert.deepEqual(side.days, ["last"]);
assert.equal(side._owner, ownerOfAll.id);
await ok("DELETE", `/api/doc/income/${side.id}`);
section("Transactions and rules");
const acct = p.accounts[0].id;
const t1 = await ok("POST", "/api/tx", { date: TODAY, description: "Cash for gas", amount: -20, account: acct, category: "Gas stations" });
assert.equal(t1.source, "manual");
assert.equal((await ok("PUT", `/api/tx/${t1.id}`, { amount: -25, category: "Auto" })).amount, -25);
if (seed) {
  const pt = await ok("PUT", "/api/tx/p-new", { category: "Auto", amount: 999 });
  assert.equal(pt.amount, -45.2, "bank amounts can’t be edited");
  assert.equal(pt.category, "Auto");
  assert.equal(pt.edited, true);
  assert.equal((await call("DELETE", "/api/tx/p-new")).status, 400, "bank transactions can’t be deleted");
}
await ok("DELETE", `/api/tx/${t1.id}`);
const rule = await ok("POST", "/api/rules", { pattern: "Fuel Stop", category: "Gas stations", apply: true });
assert.equal(rule.rules["fuel stop"], "Gas stations");
if (seed) assert.equal((await ok("GET", "/api/data")).transactions.find((t2) => t2.id === "p-new").category, "Auto", "rules don’t override hand edits");
await ok("DELETE", "/api/rules", { pattern: "fuel stop" });
section("Bank sync (Plaid faked)");
const realFetch = globalThis.fetch;
let raced = false;
globalThis.fetch = async (url, init) => {
  const path = new URL(url).pathname;
  const ok200 = (j) => new Response(JSON.stringify(j));
  if (path === "/accounts/get" && !raced) {
    raced = true;
    await ctx.kv.put("plaid:items", JSON.stringify([...await ctx.kv.get("plaid:items", "json"), { item_id: "late", institution: "Late Bank", access_token: "late-token", owner: "m-late" }]));
  }
  if (path === "/accounts/get") return ok200({ accounts: [{ account_id: "acc-chk", name: "Checking", mask: "1111", type: "depository", balances: { current: 900, available: 880.5 } }, { account_id: "acc-card", name: "Card", mask: "4321", type: "credit", balances: { current: 1200, limit: 5e3 } }] });
  if (path === "/liabilities/get") return ok200({ liabilities: { credit: [{ account_id: "acc-card", aprs: [{ apr_type: "purchase_apr", apr_percentage: 27.99 }], minimum_payment_amount: 40, next_payment_due_date: "2026-11-21" }] } });
  if (!String(url).startsWith("https://push.example/")) plaidCalls.push(path);
  if (path === "/item/get") return ok200({ item: { item_id: "item-1" }, status: { transactions: { last_successful_update: `${TODAY}T11:02:00Z` } } });
  if (path === "/transactions/sync") return ok200({
    added: [
      { transaction_id: "posted", pending_transaction_id: "new", account_id: "acc-chk", amount: 45.2, date: TODAY, name: "FUEL STOP 88", merchant_name: "Fuel Stop", pending: false, personal_finance_category: { primary: "TRANSPORTATION", detailed: "TRANSPORTATION_GAS" } },
      { transaction_id: "card1", account_id: "acc-card", amount: 12, date: TODAY, name: "Coffee", pending: false, personal_finance_category: { primary: "FOOD_AND_DRINK" } },
      // Posted for the next business day, with no purchase date from the bank.
      { transaction_id: "ahead", account_id: "acc-chk", amount: 40, date: addDays(TODAY, 1), name: "Gas station", pending: false, personal_finance_category: { primary: "TRANSPORTATION", detailed: "TRANSPORTATION_GAS" } }
    ],
    modified: [],
    removed: [{ transaction_id: "new" }],
    next_cursor: "c1",
    has_more: false
  });
  if (String(url).startsWith("https://push.example/")) {
    pushes.push(String(url));
    return new Response("", { status: 201 });
  }
  return new Response("{}", { status: 404 });
};
const pushes = [];
const plaidCalls = [];
await ok("POST", "/api/plaid/sync", {});
assert.ok(plaidCalls.includes("/transactions/sync"), "the refresh asked Plaid");
const calls1 = plaidCalls.length;
assert.equal((await ok("POST", "/api/plaid/sync", {})).skipped, "just refreshed", "a second refresh right after is skipped");
await runScheduled(ctx, new Date(`${TODAY}T08:20:00Z`));
assert.equal(plaidCalls.length, calls1, "and so is the timer, within 15 minutes of the last one");
const afterRace = await ctx.kv.get("plaid:items", "json");
assert.ok(afterRace.some((i) => i.item_id === "late") && afterRace.find((i) => i.item_id === "item-1").cursor === "c1", "a sync doesn’t undo a link made while it ran");
await ctx.kv.put("plaid:items", JSON.stringify(afterRace.filter((i) => i.item_id !== "late")));
p = await ok("GET", "/api/data");
if (seed) {
  assert.ok(!p.transactions.some((t2) => t2.id === "p-new"), "pending transaction replaced");
  assert.equal(p.transactions.find((t2) => t2.id === "p-posted")?.category, "Auto", "category set on the pending charge carried over");
  const ahead = p.transactions.find((t2) => t2.id === "p-ahead");
  assert.equal(ahead?.date, addDays(TODAY, 1), "a charge the bank dates ahead keeps the bank’s date");
  const aheadData = assemble(p);
  const week = spendingWeek(aheadData, TODAY);
  if (ahead.date <= week.end) assert.ok(week.tx.some((t2) => t2.id === "p-ahead"), "and counts in this week’s spending money right away");
  assert.equal(p.accounts.find((a) => a.id === "checking").balance, 880.5);
}
const links = await ok("POST", "/api/plaid/map", { account_id: "acc-card", target: "store-card" });
assert.ok(links.accounts.find((a) => a.account_id === "acc-card").linkedTo);
p = await ok("GET", "/api/data");
const card = p.debts.find((d) => d.link === "acc-card");
if (card) {
  assert.equal(card.balance, 1200);
  assert.equal(card.apr, 0.2799);
  assert.equal(card.minimum, 40);
  assert.equal(card.dueDay, 21);
  assert.ok(p.transactions.some((t2) => t2.id === "p-card1" && t2.account === card.id), "card transactions follow the link");
}
assert.equal((await ok("GET", "/api/plaid/data")).items[0]?.cursor, void 0, "link info has no cursor or token");
assert.equal((await ok("GET", "/api/plaid/data")).items[0]?.bankAt, `${TODAY}T11:02:00Z`, "it says when Plaid last heard from the bank");
{
  const stamp = async () => (await ctx.db.all("SELECT id, updated FROM docs WHERE kind IN ('account', 'debt') AND json_extract(data, '$.link') IS NOT NULL ORDER BY id")).map((r2) => `${r2.id}@${r2.updated}`).join();
  const before = await stamp();
  await ctx.kv.put("plaid:lastSync", "0");
  await ok("POST", "/api/plaid/sync", {});
  assert.equal(await stamp(), before, "unchanged records stay as they were");
  await ctx.kv.put("plaid:lastSync", "0");
  await ctx.db.run("INSERT INTO kv (k, v, exp) VALUES ('plaid:running', 'x', ?)", [Date.now() + 6e4]);
  assert.equal((await ok("POST", "/api/plaid/sync", {})).skipped, "already refreshing");
  await ctx.db.run("UPDATE kv SET exp = ? WHERE k = 'plaid:running'", [Date.now() - 1]);
  assert.ok((await ok("POST", "/api/plaid/sync", {})).syncedAt, "a refresh that died halfway doesn’t block the next one");
}
section("Export, schedule, check-offs, timer");
const backup = await ok("GET", "/api/export");
assert.ok(backup.accounts.length && !JSON.stringify(backup).includes("access-secret"), "backup has records but no bank tokens");
const sch = await ok("POST", "/api/schedule", { times: [{ at: "08:00", kind: "summary" }], daysAhead: 3 });
assert.equal(sch.times[0].at, "08:00");
await ok("POST", "/api/checks", { date: TODAY, key: "xfer-savings", amount: 100 });
{
  const saved = await ok("POST", "/api/checks", { date: TODAY, key: "xfer-checking", amount: 50, from: "savings", to: "checking", since: addDays(TODAY, -1) });
  const { at: tickedAt, ...tick } = saved[TODAY]["xfer-checking"];
  assert.deepEqual(tick, { amount: 50, from: "savings", to: "checking", since: addDays(TODAY, -1), on: TODAY }, "a check-off says where the money went and when");
  assert.ok(Math.abs(Date.parse(tickedAt) - Date.now()) < 6e4, "and the moment it was ticked");
  assert.deepEqual((await ok("GET", "/api/data")).checks[TODAY]["xfer-checking"].amount, 50, "and comes with the data");
  assert.equal((await call("POST", "/api/checks", { date: TODAY, key: "xfer-checking", amount: 50, from: "bad id!" })).status, 400);
  const withSteps = await ok("POST", "/api/checks", { date: TODAY, key: "xfer-checking", amount: 50, steps: ["xfer-checking", "extra-card", "xfer-checking"] });
  assert.deepEqual(withSteps[TODAY]["xfer-checking"].steps, ["xfer-checking", "extra-card"], "and the steps on the card then");
  for (const steps of [["Bad key!"], "xfer-checking", [7], Array(41).fill("xfer-checking")]) {
    assert.equal((await call("POST", "/api/checks", { date: TODAY, key: "xfer-checking", amount: 50, steps })).status, 400, JSON.stringify(steps).slice(0, 40));
  }
  await ok("POST", "/api/checks", { date: TODAY, key: "xfer-checking", amount: null });
  assert.deepEqual((await ok("POST", "/api/checks", { date: TODAY, key: "skip-extras", skip: true }))[TODAY]["skip-extras"], { skip: true, on: TODAY });
  assert.equal((await ok("GET", "/api/data")).checks[TODAY]["skip-extras"].skip, true);
  assert.equal((await ok("POST", "/api/checks", { date: TODAY, key: "skip-extras", skip: false }))[TODAY]?.["skip-extras"], void 0, "and undone");
}
{
  const me0 = (await ok("GET", "/api/data")).household.me;
  const meCtx = { ...ctx, me: await getDoc(db, "member", me0.id), members: [], via: "test" };
  assert.equal((await ok("GET", "/api/data")).follow, "plan", "the plan, until Full pay is picked");
  assert.equal((await call("POST", "/api/follow", { plan: "other" })).status, 400);
  assert.deepEqual(await ok("POST", "/api/follow", { plan: "full" }), { follow: "full" });
  assert.equal((await ok("GET", "/api/data")).follow, "full");
  const payId = (await ok("GET", "/api/data")).incomes[0].id;
  const planned = (await loadPlanData(meCtx)).profile.incomes[0].amount;
  assert.ok(planned !== 2500, "no full paycheck entered: still the plan");
  await ok("PUT", `/api/doc/income/${payId}`, { fullAmount: 2500 });
  const full = (await loadPlanData(meCtx)).profile.incomes[0];
  assert.deepEqual([full.amount, full.vacationFrom ?? null], [2500, null], "Full pay: the notifications plan with the full paycheck");
  await ok("POST", "/api/follow", { plan: "plan" });
  assert.equal((await ok("GET", "/api/data")).follow, "plan");
  assert.equal((await loadPlanData(meCtx)).profile.incomes[0].amount, planned, "and back on the plan");
  await ok("PUT", `/api/doc/income/${payId}`, { fullAmount: null });
  assert.equal(await ctx.kv.get(`follow:${me0.id}`), null, "the plan is the default: nothing kept");
}
await runScheduled(ctx, new Date(`${TODAY}T12:07:00Z`));
if (seed) assert.equal(pushes.length, 1, "the 8:00 summary went to the saved device, signed with the carried-over key");
await runScheduled(ctx, new Date(`${TODAY}T12:09:00Z`));
if (seed) assert.equal(pushes.length, 1, "and only once");
globalThis.fetch = realFetch;
assert.equal((await call("GET", "/api/nope")).status, 404);
const cross = await handle(new Request("http://local/api/doc/note", { method: "POST", headers: { Origin: "https://evil.example" }, body: '{"text":"x"}' }), ctx);
assert.equal(cross.status, 403, "changes from another website are refused");
const same = await handle(new Request("http://local/api/doc/note", { method: "POST", headers: { Origin: "http://local" }, body: '{"text":"same site"}' }), ctx);
assert.equal(same.status, 200, "changes from the app itself are fine");
section("Passkey sign-in and household privacy");
const enc = (s) => new TextEncoder().encode(s);
const unb64u = (s) => new Uint8Array(Buffer.from(s, "base64url"));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p2) => n + p2.length, 0));
  let i = 0;
  for (const p2 of parts) {
    out.set(p2, i);
    i += p2.length;
  }
  return out;
};
const sha = async (b2) => new Uint8Array(await crypto.subtle.digest("SHA-256", b2));
function cborEncode(v) {
  const out = [];
  const head = (major, n) => {
    if (n < 24) out.push(major << 5 | n);
    else if (n < 256) out.push(major << 5 | 24, n);
    else out.push(major << 5 | 25, n >> 8, n & 255);
  };
  const item = (x) => {
    if (typeof x === "number") return x >= 0 ? head(0, x) : head(1, -1 - x);
    if (typeof x === "string") {
      const b2 = enc(x);
      head(3, b2.length);
      out.push(...b2);
      return;
    }
    if (x instanceof Uint8Array) {
      head(2, x.length);
      out.push(...x);
      return;
    }
    if (x instanceof Map) {
      head(5, x.size);
      for (const [k, val] of x) {
        item(k);
        item(val);
      }
      return;
    }
    throw new Error("cbor");
  };
  item(v);
  return new Uint8Array(out);
}
const der = (raw) => {
  const int = (b2) => {
    let i = 0;
    while (i < b2.length - 1 && b2[i] === 0) i++;
    const v = b2.slice(i);
    return v[0] & 128 ? concat(new Uint8Array([0]), v) : v;
  };
  const [r2, s] = [int(raw.slice(0, 32)), int(raw.slice(32))];
  return concat(new Uint8Array([48, r2.length + s.length + 4, 2, r2.length]), r2, new Uint8Array([2, s.length]), s);
};
async function authenticator() {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const rawId = crypto.getRandomValues(new Uint8Array(16));
  const id = b64u(rawId);
  const u32 = (n) => new Uint8Array([n >>> 24, n >> 16 & 255, n >> 8 & 255, n & 255]);
  return {
    id,
    async create(o3, origin) {
      const clientData = enc(JSON.stringify({ type: "webauthn.create", challenge: o3.challenge, origin }));
      const cose = cborEncode(new Map([[1, 2], [3, -7], [-1, 1], [-2, unb64u(jwk.x)], [-3, unb64u(jwk.y)]]));
      const authData = concat(await sha(enc(o3.options.rp.id)), new Uint8Array([69]), u32(0), new Uint8Array(16), new Uint8Array([0, rawId.length]), rawId, cose);
      const att = cborEncode(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
      return { id, rawId: id, type: "public-key", response: { clientDataJSON: b64u(clientData), attestationObject: b64u(att) } };
    },
    async get(o3, origin, { flags = 5 } = {}) {
      const clientData = enc(JSON.stringify({ type: "webauthn.get", challenge: o3.challenge, origin }));
      const authData = concat(await sha(enc(o3.options.rpId)), new Uint8Array([flags]), u32(0));
      const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, concat(authData, await sha(clientData))));
      return { id, rawId: id, type: "public-key", response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(der(sig)), userHandle: null } };
    }
  };
}
const ORIGIN = "http://local";
const hdb = sqlite(new DatabaseSync(":memory:"));
await ensureSchema(hdb);
await importOnce(hdb, { seed, today: TODAY });
await upgradeData(hdb);
const hdev = { db: hdb, kv: sqlKv(hdb), env: { SETUP_CODE: "correct-horse-9" }, today: () => TODAY, defer: () => {
}, devEmail: "owner@example.com" };
const anon = { ...hdev, devEmail: null };
const req = async (method, path, body, { cookie, c = anon, ip } = {}) => {
  const headers = { ...cookie ? { Cookie: `sid=${cookie}` } : {}, ...ip ? { "CF-Connecting-IP": ip } : {} };
  const res = await handle(new Request(`${ORIGIN}${path}`, { method, headers, body: body === void 0 ? void 0 : JSON.stringify(body) }), c);
  return { status: res.status, body: await res.json(), sid: /(?:^|,\s*)sid=([^;]*)/.exec(res.headers.get("Set-Cookie") || "")?.[1] };
};
const must = async (...a) => {
  const r2 = await req(...a);
  assert.ok(r2.status < 300, `${a[0]} ${a[1]} -> ${r2.status} ${JSON.stringify(r2.body)}`);
  return r2;
};
assert.equal((await req("GET", "/api/data")).status, 401, "nothing without signing in");
assert.equal((await req("GET", "/api/export")).status, 401);
let st = (await req("GET", "/api/auth/status")).body;
assert.equal(st.signedIn, false);
assert.equal(st.setupNeeded, true, "no one has signed in yet");
const dev = (await must("GET", "/api/data", void 0, { c: hdev })).body;
assert.equal(dev.household.me.role, "owner", "the first login becomes the owner");
assert.equal(dev.household.hasPasskey, false);
if (seed) assert.equal(dev.accounts.length, seed.profile.accounts.length, "and everything that was there is theirs");
const ownerId = dev.household.me.id;
const ownerKey = await authenticator();
let o = (await must("POST", "/api/auth/register/options", {}, { c: hdev })).body;
assert.equal(o.options.rp.id, "local");
let r = await must("POST", "/api/auth/register/verify", { state: o.state, credential: await ownerKey.create(o, ORIGIN) }, { c: hdev });
assert.ok(r.sid, "adding a passkey signs you in with it");
assert.equal((await req("GET", "/api/data", void 0, { c: hdev })).body.household.hasPasskey, true);
o = (await must("POST", "/api/auth/login/options", {})).body;
const assertion = await ownerKey.get(o, ORIGIN);
r = await must("POST", "/api/auth/login/verify", { state: o.state, credential: assertion });
const ownerSid = r.sid;
assert.equal((await must("GET", "/api/data", void 0, { cookie: ownerSid })).body.household.me.id, ownerId);
assert.equal((await req("POST", "/api/auth/login/verify", { state: o.state, credential: assertion })).status, 400, "a sign-in can’t be replayed");
o = (await must("POST", "/api/auth/login/options", {})).body;
assert.equal((await req("POST", "/api/auth/login/verify", { state: o.state, credential: await ownerKey.get(o, "https://evil.example") })).status, 400, "a passkey from another site is refused");
assert.equal((await req("POST", "/api/auth/login/verify", { state: o.state, credential: await ownerKey.get(o, ORIGIN, { flags: 1 }) })).status, 400, "Face ID (user verification) is required");
const o2 = (await must("POST", "/api/auth/login/options", {})).body;
assert.equal((await req("POST", "/api/auth/login/verify", { state: o2.state, credential: await ownerKey.get(o, ORIGIN) })).status, 400, "a signature for another challenge is refused");
const forged = { ...await ownerKey.get(o2, ORIGIN) };
forged.response = { ...forged.response, signature: (await (await authenticator()).get(o2, ORIGIN)).response.signature };
assert.equal((await req("POST", "/api/auth/login/verify", { state: o2.state, credential: forged })).status, 400, "someone else’s key can’t sign for this passkey");
assert.equal((await req("POST", "/api/auth/login/verify", { state: o2.state.replace(/.$/, (c) => c === "A" ? "B" : "A"), credential: await ownerKey.get(o2, ORIGIN) })).status, 400, "a tampered state is refused");
assert.equal((await req("GET", "/api/data", void 0, { cookie: "x".repeat(43) })).status, 401, "a made-up session is refused");
const asOwner = (m, p2, b2) => req(m, p2, b2, { cookie: ownerSid });
assert.equal((await asOwner("POST", "/api/household/invite", { kind: "join" })).status, 400, "set your name before inviting");
await must("PUT", "/api/household/me", { name: "Alex" }, { cookie: ownerSid });
const inviteUrl = (await must("POST", "/api/household/invite", { kind: "join", name: "Sam" }, { cookie: ownerSid })).body.url;
assert.ok(inviteUrl.startsWith(`${ORIGIN}/#invite=`));
const token = inviteUrl.split("#invite=")[1];
const info = (await must("POST", "/api/auth/invite", { invite: token })).body;
assert.equal(info.kind, "join");
assert.equal(info.by, "Alex");
assert.equal((await req("POST", "/api/auth/register/options", { invite: token })).status, 400, "joining needs a name");
const spouseKey = await authenticator();
o = (await must("POST", "/api/auth/register/options", { invite: token, name: "Sam" })).body;
r = await must("POST", "/api/auth/register/verify", { state: o.state, credential: await spouseKey.create(o, ORIGIN) });
const spouseSid = r.sid;
assert.equal(r.body.me.role, "member");
const spouseId = r.body.me.id;
assert.equal((await req("POST", "/api/auth/register/options", { invite: token, name: "Pat" })).status, 400, "an invite works once");
const asSpouse = (m, p2, b2) => req(m, p2, b2, { cookie: spouseSid });
let sp = (await asSpouse("GET", "/api/data")).body;
assert.deepEqual(sp.household.members.map((x) => x.name).sort(), ["Alex", "Sam"]);
assert.equal(sp.accounts.length, dev.accounts.length, "everything is shared to start");
assert.equal((await asSpouse("POST", "/api/household/invite", { kind: "join" })).status, 400, "only the owner invites people");
assert.equal((await asSpouse("DELETE", "/api/household/member", { id: ownerId })).status, 400);
const priv = (await must("POST", "/api/doc/account", { name: "Alex savings", balance: 5e3, _private: 1 }, { cookie: ownerSid })).body;
const bal = (await must("POST", "/api/doc/account", { name: "Alex checking", balance: 1200, _private: 2 }, { cookie: ownerSid })).body;
const joint = (await must("POST", "/api/doc/account", { name: "Joint checking", balance: 300, _owner: "joint" }, { cookie: ownerSid })).body;
assert.equal(priv._owner, ownerId);
assert.equal(joint._private, 0);
await must("POST", "/api/tx", { date: TODAY, description: "Secret thing", amount: -50, account: priv.id, category: "Shopping" }, { cookie: ownerSid });
await must("POST", "/api/tx", { date: TODAY, description: "Balance-only thing", amount: -20, account: bal.id, category: "Shopping" }, { cookie: ownerSid });
const gym = (await must("POST", "/api/doc/bill", { name: "Gym", amount: 30, dueDays: "3", paidFrom: priv.id }, { cookie: ownerSid })).body;
assert.equal(gym._owner, "joint", "bills start out joint");
sp = (await asSpouse("GET", "/api/data")).body;
assert.ok(!sp.accounts.some((a) => a.id === priv.id), "a private account doesn’t show");
const seenBal = sp.accounts.find((a) => a.id === bal.id);
assert.equal(seenBal.balance, 1200);
assert.equal(seenBal._limited, true);
assert.ok(!sp.transactions.some((t2) => t2.account === priv.id || t2.account === bal.id), "neither do their transactions");
assert.equal(sp.bills.find((b2) => b2.id === gym.id).paidFrom, "_hidden", "a bill paid from it doesn’t say which account");
assert.ok(!JSON.stringify(sp).includes("Alex savings") && !JSON.stringify(sp).includes("Secret thing"));
assert.equal((await asSpouse("PUT", `/api/doc/account/${priv.id}`, { balance: 1 })).status, 404, "can’t change what you can’t see");
assert.equal((await asSpouse("DELETE", `/api/doc/account/${priv.id}`)).status, 404);
assert.equal((await asSpouse("PUT", `/api/doc/account/${bal.id}`, { balance: 1 })).status, 403, "or what you only see the balance of");
assert.equal((await asSpouse("POST", "/api/tx", { date: TODAY, description: "x", amount: -1, account: bal.id, category: "Other" })).status, 400, "or add to it");
await must("PUT", `/api/doc/bill/${gym.id}`, { amount: 35, paidFrom: "_hidden" }, { cookie: spouseSid });
assert.equal((await getDoc(hdb, "bill", gym.id)).paidFrom, priv.id, "saving a hidden link keeps it");
assert.equal((await getDoc(hdb, "bill", gym.id)).amount, 35);
const alexCard = (await must("POST", "/api/doc/debt", { name: "Alex card", balance: 900, apr: 0.2, payment: 50 }, { cookie: ownerSid })).body;
assert.equal((await asSpouse("PUT", `/api/doc/debt/${alexCard.id}`, { _owner: spouseId })).status, 400, "can’t take someone else’s");
assert.equal((await asSpouse("PUT", `/api/doc/debt/${alexCard.id}`, { _private: 1 })).status, 400, "or hide it from them");
await must("PUT", `/api/doc/debt/${alexCard.id}`, { payment: 60 }, { cookie: spouseSid });
assert.equal((await asOwner("PUT", `/api/doc/account/${joint.id}`, { _private: 1 })).status, 400, "joint things are seen by everyone");
assert.equal((await asOwner("PUT", `/api/doc/account/${priv.id}`, { _owner: spouseId })).status, 400, "can’t give it away and keep it private");
assert.equal((await asOwner("PUT", `/api/doc/bill/${gym.id}`, { _private: 2 })).status, 400, "balance-only is for accounts and debts");
const mine = (await must("POST", "/api/doc/sub", { name: "Sam’s app", amount: 5, _private: 1 }, { cookie: spouseSid })).body;
assert.ok(!(await asOwner("GET", "/api/data")).body.subs.some((x) => x.id === mine.id), "privacy works both ways");
const gift = (await must("POST", "/api/tx", { date: TODAY, description: "Gift for Alex", amount: -80, account: joint.id, category: "Shopping", _hide: "private" }, { cookie: spouseSid })).body;
let ow = (await asOwner("GET", "/api/data")).body;
let seen = ow.transactions.find((t2) => t2.id === gift.id);
assert.equal(seen.description, "Private");
assert.equal(seen.amount, -80, "the amount still counts");
assert.equal(seen.category, "Private", "and comes out of the spending money");
assert.equal(seen.private, true);
assert.equal((await asOwner("PUT", `/api/tx/${gift.id}`, { category: "Other" })).status, 403);
await must("PUT", `/api/tx/${gift.id}`, { _hide: "hidden" }, { cookie: spouseSid });
ow = (await asOwner("GET", "/api/data")).body;
assert.ok(!ow.transactions.some((t2) => t2.id === gift.id), "hidden completely");
assert.equal((await asOwner("DELETE", `/api/tx/${gift.id}`)).status, 404);
sp = (await asSpouse("GET", "/api/data")).body;
assert.equal(sp.transactions.find((t2) => t2.id === gift.id).hidden, "hidden", "the person who hid it still sees it");
await must("PUT", `/api/tx/${gift.id}`, { _hide: "" }, { cookie: spouseSid });
assert.equal((await asOwner("GET", "/api/data")).body.transactions.find((t2) => t2.id === gift.id).description, "Gift for Alex");
assert.equal((await asSpouse("PUT", `/api/tx/${gift.id}`, { _hide: "secret" })).status, 400);
const twin = (await must("POST", "/api/doc/account", { name: "Alex savings" }, { cookie: spouseSid })).body;
assert.match(twin.id, /^alex-savings-[a-z0-9]{5}$/);
assert.notEqual(twin.id, priv.id, "a new id says nothing about other records with the same name");
await must("DELETE", `/api/doc/account/${twin.id}`, void 0, { cookie: spouseSid });
await putDoc(hdb, "debt", priv.id, { name: "Same id", balance: 1 }, { owner: spouseId });
assert.ok(!(await asSpouse("GET", "/api/data")).body.transactions.some((t2) => t2.account === priv.id), "a shared id gets the lesser access");
assert.equal((await asSpouse("POST", "/api/tx", { date: TODAY, description: "x", amount: -1, account: priv.id, category: "Other" })).status, 400);
await hdb.run("DELETE FROM docs WHERE kind = 'debt' AND id = ?", [priv.id]);
assert.equal((await must("PUT", `/api/doc/bill/${gym.id}`, { amount: 36 }, { cookie: spouseSid })).body.paidFrom, "_hidden");
const everydayBefore = (await getDoc(hdb, "settings", "household")).everydayAccount;
await must("PUT", "/api/settings", { everydayAccount: priv.id }, { cookie: ownerSid });
assert.equal((await asSpouse("GET", "/api/data")).body.settings.everydayAccount, "_hidden");
assert.equal((await must("PUT", "/api/settings", { roundTo: 10 }, { cookie: spouseSid })).body.everydayAccount, "_hidden");
assert.equal((await getDoc(hdb, "settings", "household")).everydayAccount, priv.id);
await must("PUT", "/api/settings", { everydayAccount: everydayBefore }, { cookie: ownerSid });
await hdb.batch([upsertTxSql([{ id: "p-copay", account: priv.id, date: TODAY, description: "Psychiatry copay", amount: -40, category: "Personal care", source: "plaid" }])]);
assert.equal((await must("POST", "/api/rules", { pattern: "psychiatry", category: "Zzz", apply: true }, { cookie: spouseSid })).body.changed, 0, "a rule can’t search someone else’s private transactions");
assert.equal((await getTx(hdb, "p-copay")).category, "Personal care", "or change them");
await must("DELETE", "/api/rules", { pattern: "psychiatry" }, { cookie: spouseSid });
await must("POST", "/api/checks", { date: TODAY, key: `xfer-${priv.id}`, amount: 400 }, { cookie: ownerSid });
assert.deepEqual((await must("GET", "/api/checks", void 0, { cookie: spouseSid })).body, {});
await must("POST", "/api/follow", { plan: "full" }, { cookie: ownerSid });
assert.deepEqual([(await asOwner("GET", "/api/data")).body.follow, (await asSpouse("GET", "/api/data")).body.follow], ["full", "plan"]);
await must("POST", "/api/follow", { plan: "plan" }, { cookie: ownerSid });
await must("POST", "/api/tx", { date: TODAY, description: "Session", amount: -90, account: priv.id, category: "Therapy" }, { cookie: ownerSid });
assert.ok(!(await asSpouse("GET", "/api/data")).body.settings.categories.includes("Therapy"));
const samPay = (await must("POST", "/api/doc/income", { name: "Sam pay", amount: 1200, frequency: "biweekly", weekday: "Friday", firstPayDate: "2026-11-06", account: joint.id }, { cookie: spouseSid })).body;
assert.equal(samPay._owner, spouseId);
assert.equal((await asOwner("PUT", `/api/doc/income/${samPay.id}`, { amount: 1 })).status, 200, "shared pay can be corrected by either of you");
await must("PUT", `/api/doc/income/${samPay.id}`, { amount: 1200 }, { cookie: spouseSid });
assert.equal((await asOwner("PUT", `/api/doc/income/${samPay.id}`, { _owner: ownerId })).status, 400, "but not taken");
await must("PUT", "/api/household/me", { budget: { weeklyEveryday: 125, everydayAccount: joint.id } }, { cookie: spouseSid });
assert.equal((await asSpouse("PUT", "/api/household/me", { budget: { weeklyEveryday: 125, everydayAccount: priv.id } })).status, 400, "spending money only in an account you can see");
const members = (await asOwner("GET", "/api/data")).body.household.members;
assert.deepEqual(members.find((m) => m.id === spouseId).budget, { weeklyEveryday: 125, everydayAccount: joint.id });
await must("PUT", "/api/settings", { money: "separate", split: "equal" }, { cookie: ownerSid });
const hmembers = [{ id: ownerId, name: "Alex", role: "owner" }, { id: spouseId, name: "Sam", role: "member" }];
const samPlan = await loadPlanData({ ...hdev, me: await getDoc(hdb, "member", spouseId), members: await Promise.all(hmembers.map((m) => getDoc(hdb, "member", m.id))), via: "test" });
assert.deepEqual(samPlan.profile.incomes.map((i) => i.name), ["Sam pay"], "Sam’s plan runs on Sam’s pay");
assert.equal(samPlan.profile.weeklyEveryday, 125);
const alexPlan = await loadPlanData({ ...hdev, me: await getDoc(hdb, "member", ownerId), members: await Promise.all(hmembers.map((m) => getDoc(hdb, "member", m.id))), via: "test" });
assert.ok(!alexPlan.profile.incomes.some((i) => i.name === "Sam pay"), "and Alex’s on Alex’s");
await must("PUT", "/api/settings", { money: "pooled" }, { cookie: ownerSid });
const pooledPlan = await loadPlanData({ ...hdev, me: await getDoc(hdb, "member", ownerId), members: await Promise.all(hmembers.map((m) => getDoc(hdb, "member", m.id))), via: "test" });
assert.ok(pooledPlan.profile.incomes.some((i) => i.name === "Sam pay"), "pooled: everyone’s pay in one plan");
const gone = (await must("POST", "/api/doc/debt", { name: "Secret card", balance: 100, _private: 1 }, { cookie: ownerSid })).body;
const leftover = (await must("POST", "/api/tx", { date: TODAY, description: "Secret card charge", amount: -5, account: gone.id, category: "Shopping" }, { cookie: ownerSid })).body;
await must("DELETE", `/api/doc/debt/${gone.id}`, void 0, { cookie: ownerSid });
assert.ok(!(await asSpouse("GET", "/api/data")).body.transactions.some((t2) => t2.id === leftover.id));
assert.equal((await asSpouse("PUT", `/api/tx/${leftover.id}`, { category: "Other" })).status, 404);
assert.equal(await getTx(hdb, leftover.id), null, "a deleted card’s typed-in transactions go with it");
ow = (await asOwner("GET", "/api/data")).body;
sp = (await asSpouse("GET", "/api/data")).body;
const last = (h) => h[h.length - 1];
assert.equal(Math.round((last(ow.history).cash - last(sp.history).cash) * 100) / 100, 5e3, "the private account is only in its owner’s chart");
assert.ok(sp.historyBy[ownerId] && sp.historyBy[spouseId] && sp.historyBy.all, "a line for each person and everyone");
assert.equal(last(sp.historyBy[spouseId]).cash, 300, "Sam’s own line: just the joint account");
{
  const privCard = (await must("POST", "/api/doc/debt", { name: "Alex private card", balance: 250, apr: 0.2, payment: 25, _private: 1 }, { cookie: ownerSid })).body;
  const ow2 = (await asOwner("GET", "/api/data")).body;
  const sp2 = (await asSpouse("GET", "/api/data")).body;
  assert.equal(last(ow2.history).parts[privCard.id], 250, "the day’s point has each card’s balance");
  assert.ok(!(privCard.id in last(sp2.history).parts), "not a card someone can’t see");
  for (const h of Object.values(sp2.historyBy)) for (const pt of h) for (const k of Object.keys(pt.parts || {})) assert.ok(sp2.debts.some((d) => d.id === k), "only cards Sam can see, in every line");
  await must("DELETE", `/api/doc/debt/${privCard.id}`, void 0, { cookie: ownerSid });
}
const backup2 = (await must("GET", "/api/export", void 0, { cookie: spouseSid })).body;
assert.ok(!JSON.stringify(backup2).includes("Alex savings") && !JSON.stringify(backup2).includes("Secret thing"), "a backup has only what you can see");
assert.ok(JSON.stringify((await must("GET", "/api/export", void 0, { cookie: ownerSid })).body).includes("Secret thing"));
const pushed = [];
const fetchBefore = globalThis.fetch;
globalThis.fetch = async (url) => {
  pushed.push(String(url));
  return new Response("", { status: 201 });
};
const devKey = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const deviceKeys = { p256dh: b64u(new Uint8Array(await crypto.subtle.exportKey("raw", devKey.publicKey))), auth: b64u(crypto.getRandomValues(new Uint8Array(16))) };
await must("POST", "/api/push/subscribe", { endpoint: "https://push.example/alex", keys: deviceKeys }, { cookie: ownerSid });
await must("POST", "/api/push/subscribe", { endpoint: "https://push.example/sam", keys: deviceKeys }, { cookie: spouseSid });
await must("POST", "/api/schedule", { times: [{ at: "09:00", kind: "summary" }], daysAhead: 3, topics: { prep: false } }, { cookie: spouseSid });
await must("POST", "/api/schedule", { times: [{ at: "10:00", kind: "summary" }], daysAhead: 3, topics: { prep: false } }, { cookie: ownerSid });
await runScheduled(hdev, new Date(`${TODAY}T13:02:00Z`));
assert.deepEqual(pushed, ["https://push.example/sam"], "Sam’s 9:00 summary went only to Sam’s phone");
await runScheduled(hdev, new Date(`${TODAY}T14:01:00Z`));
assert.deepEqual(pushed.slice(1), ["https://push.example/alex"], "and Alex’s 10:00 one only to Alex’s");
globalThis.fetch = fetchBefore;
const samChecking = (await must("POST", "/api/doc/account", { name: "Sam checking", balance: 70, _private: 2 }, { cookie: spouseSid })).body;
await must("POST", "/api/tx", { date: TODAY, description: "Sam lunch", amount: -12, account: samChecking.id, category: "Dining out" }, { cookie: spouseSid });
await hdev.kv.put("plaid:items", JSON.stringify([{ item_id: "sam-item", institution: "Sam Bank", access_token: "sam-secret", owner: spouseId }]));
await hdev.kv.put("plaid:live", JSON.stringify({ syncedAt: null, accounts: [{ account_id: "sam-acc", item_id: "sam-item", name: "Sam card", mask: "9999", type: "credit", current: 10 }], liabilities: {} }));
const ownerLinks = (await must("GET", "/api/plaid/data", void 0, { cookie: ownerSid })).body;
assert.ok(ownerLinks.items[0].others && !ownerLinks.accounts.length && !JSON.stringify(ownerLinks).includes("sam-secret"));
assert.equal((await asOwner("POST", "/api/plaid/map", { account_id: "sam-acc", target: joint.id })).status, 400, "can’t take over someone else’s bank account");
assert.equal((await asOwner("POST", "/api/plaid/remove", { item_id: "sam-item" })).status, 400);
assert.equal((await must("GET", "/api/plaid/data", void 0, { cookie: spouseSid })).body.accounts.length, 1);
await hdb.run("UPDATE kv SET v = json_set(v, '$.renewed', 1, '$.created', 1) WHERE k LIKE 'sess:%'");
assert.equal((await must("GET", "/api/data", void 0, { cookie: spouseSid })).sid, spouseSid, "an old session gets a fresh cookie");
const hh = (await must("GET", "/api/household", void 0, { cookie: ownerSid })).body;
assert.equal(hh.devices.length, 1);
assert.equal(hh.devices[0].current, true);
assert.equal((await asSpouse("DELETE", "/api/household/device", { id: ownerKey.id })).status, 400, "can’t remove someone else’s passkey");
await must("DELETE", "/api/household/device", { id: ownerKey.id }, { cookie: ownerSid });
assert.equal((await asOwner("GET", "/api/data")).status, 401, "removing a passkey signs out what it signed in");
o = (await must("POST", "/api/auth/login/options", {})).body;
assert.equal((await req("POST", "/api/auth/login/verify", { state: o.state, credential: await ownerKey.get(o, ORIGIN) })).status, 400, "and it no longer signs in");
assert.equal((await asSpouse("POST", "/api/follow", { plan: "full" })).status, 200);
assert.equal(await hdev.kv.get(`follow:${spouseId}`), "full");
await must("DELETE", "/api/household/member", { id: spouseId }, { c: hdev });
assert.equal((await asSpouse("GET", "/api/data")).status, 401, "a removed person is signed out");
assert.equal(await hdev.kv.get(`follow:${spouseId}`), null, "and the plan they followed is forgotten with them");
o = (await must("POST", "/api/auth/login/options", {})).body;
assert.equal((await req("POST", "/api/auth/login/verify", { state: o.state, credential: await spouseKey.get(o, ORIGIN) })).status, 400, "and can’t sign in");
ow = (await must("GET", "/api/data", void 0, { c: hdev })).body;
assert.ok(!ow.subs.some((x) => x.id === mine.id), "what they kept private stays private");
assert.ok(!ow.accounts.some((a) => a.id === samChecking.id) && !ow.transactions.some((t2) => t2.description === "Sam lunch"), "balance-only too: it doesn’t open up");
assert.equal((await hdev.kv.get("plaid:items", "json") || []).length, 0, "their bank links are disconnected");
assert.equal(ow.household.members.length, 1);
const sdb = sqlite(new DatabaseSync(":memory:"));
await ensureSchema(sdb);
await importOnce(sdb, { today: TODAY });
await upgradeData(sdb);
const sctx = { db: sdb, kv: sqlKv(sdb), env: { SETUP_CODE: "correct-horse-9" }, today: () => TODAY, defer: () => {
} };
st = (await req("GET", "/api/auth/status", void 0, { c: sctx })).body;
assert.equal(st.setupNeeded && st.canSetup, true);
assert.match((await req("POST", "/api/auth/register/options", { name: "Jo", code: "short-code" }, { c: { ...sctx, env: { SETUP_CODE: "short-code" } } })).body.error, /12 characters/, "a short setup code isn’t accepted");
const burst = await Promise.all(Array.from({ length: 15 }, () => req("POST", "/api/auth/register/options", { name: "Mallory", code: "guess-guess-1" }, { c: sctx, ip: "203.0.113.9" })));
const checked = burst.filter((x) => /isn’t right/.test(x.body.error)).length;
assert.ok(burst.every((x) => x.status === 400) && checked <= 10, `guesses sent all at once are all counted (${checked} checked)`);
assert.equal((await req("POST", "/api/auth/register/options", { name: "Jo", code: "wrong-code-1" }, { c: sctx })).status, 400, "wrong setup code");
assert.equal((await req("POST", "/api/auth/register/options", { name: "Jo", code: "correct-horse-9" }, { c: { ...sctx, env: {} } })).status, 400, "no setup code set: no setup");
const joKey = await authenticator();
o = (await must("POST", "/api/auth/register/options", { name: "Jo", code: "correct-horse-9" }, { c: sctx })).body;
r = await must("POST", "/api/auth/register/verify", { state: o.state, credential: await joKey.create(o, ORIGIN) }, { c: sctx });
const jo = (await must("GET", "/api/data", void 0, { c: sctx, cookie: r.sid })).body;
assert.equal(jo.household.me.name, "Jo");
assert.equal(jo.household.me.role, "owner");
assert.equal((await req("POST", "/api/auth/register/options", { name: "Eve" }, { c: sctx })).status, 400, "after that, only invites");
o = (await must("POST", "/api/auth/register/options", { name: "Eve", code: "correct-horse-9" }, { c: sctx })).body;
assert.equal(o.options.user.name, "Jo", "the setup code can add a passkey for the owner (locked out)");
const fresh3 = (await must("GET", "/api/auth/status", void 0, { c: sctx })).body;
assert.equal(fresh3.setupNeeded, false);
section("Pay on any schedule, pooled or separate money");
{
  const house = {
    today: "2026-10-30",
    utilities: {},
    history: [],
    cardTx: [],
    subscriptions: [],
    notes: [],
    transactions: [],
    household: { members: [{ id: "ma", name: "A" }, { id: "mb", name: "B", budget: { weeklyEveryday: 150 } }] },
    profile: {
      incomes: [
        { id: "a", name: "A pay", amount: 1e3, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-11-04", account: "joint", _owner: "ma" },
        { id: "b", name: "B pay", amount: 1500, frequency: "biweekly", weekday: "Friday", firstPayDate: "2026-11-06", account: "bacct", _owner: "mb" },
        { id: "c", name: "Side", amount: 400, frequency: "monthly", days: ["last"], account: "joint", _owner: "ma" }
      ],
      weeklyEveryday: 350,
      everydayAccount: "joint",
      everydayCategories: [],
      roundTo: 10,
      money: "pooled",
      split: "equal",
      emergencyFund: { target: 1e3, floor: 500, maxPerPayday: 250, account: "joint", buffer: { amount: 0 } },
      accounts: [{ id: "joint", name: "Joint", balance: 800, asOf: "2026-10-30", _owner: "joint" }, { id: "bacct", name: "B checking", balance: 300, asOf: "2026-10-30", _owner: "mb" }],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: "2026-10-30"
    },
    debts: [
      { id: "acard", name: "A card", balance: 2e3, apr: 0.25, payment: 60, dueDay: 10, paidFrom: "joint", _owner: "ma", balanceAsOf: "2026-10-30" },
      { id: "car", name: "Car", balance: 12e3, apr: 0.06, payment: 400, dueDay: 1, paidFrom: "joint", _owner: "joint", balanceAsOf: "2026-10-30" }
    ],
    bills: [{ id: "rent", name: "Rent", amount: 1400, dueDays: [1], paidFrom: "joint", _owner: "joint" }, { id: "gym", name: "Gym", amount: 40, dueDays: [5], paidFrom: "bacct", _owner: "mb" }]
  };
  assert.deepEqual(
    paychecks(house.profile, "2026-11-01", "2026-11-30").map((c) => c.date),
    ["2026-11-04", "2026-11-06", "2026-11-11", "2026-11-18", "2026-11-20", "2026-11-25", "2026-11-30"],
    "weekly, every other Friday and the last day, merged"
  );
  assert.equal(Math.round(monthlyIncome(house.profile) * 100) / 100, Math.round((1e3 * 52 / 12 + 1500 * 26 / 12 + 400) * 100) / 100);
  assert.equal(weekStartOf(house.profile), "Wednesday");
  const pds = paydayPlan(house, "2026-10-30", 8).paydays;
  for (const x of pds) assert.equal(x.spending, Math.round(350 * x.days / 7 * 100) / 100, "spending money covers the days until the next payday");
  assert.deepEqual(pds.slice(0, 3).map((x) => [x.date, x.days]), [["2026-10-31", 4], ["2026-11-04", 2], ["2026-11-06", 5]]);
  const semi = paydayPlan({ ...house, profile: { ...house.profile, incomes: [{ id: "s", name: "S", amount: 2e3, frequency: "semimonthly", days: [15, "last"], account: "joint" }] } }, "2026-10-30", 3).paydays;
  assert.deepEqual(semi.map((x) => x.date), ["2026-10-31", "2026-11-15", "2026-11-30"]);
  const both = paydayPlan({ ...house, profile: { ...house.profile, incomes: [
    { id: "x", name: "X", amount: 1e3, frequency: "weekly", weekday: "Friday", account: "joint" },
    { id: "y", name: "Y", amount: 800, frequency: "weekly", weekday: "Friday", account: "bacct" }
  ] } }, "2026-10-30", 1).paydays[0];
  assert.equal(both.pay, 1800);
  assert.deepEqual(both.moves.map(({ id, total }) => ({ id, total })), [{ id: "bacct", total: 800 }], "a paycheck that lands where nothing needs it moves to the pay account");
  assert.equal(both.keep.total + both.transfers.reduce((t2, x) => t2 + x.total, 0) - both.moves.reduce((t2, x) => t2 + x.total, 0), 1e3);
  assert.equal(paydayPlan({ ...house, profile: { ...house.profile, incomes: [] } }, "2026-10-30", 4).paydays.length, 0, "no pay, no paydays");
  assert.equal(payoffPlan({ ...house, debts: [] }).debtFree, "2026-10", "no debts: debt-free now");
  const sep = { ...house, profile: { ...house.profile, money: "separate" } };
  assert.equal(shareOf(sep, "ma"), 0.5);
  const a = personData(sep, "ma");
  const bp = personData(sep, "mb");
  assert.deepEqual(a.profile.incomes.map((i) => i.id), ["a", "c"]);
  assert.deepEqual(a.debts.map((d) => [d.id, d.balance, d.payment]), [["acard", 2e3, 60], ["car", 6e3, 200]]);
  assert.deepEqual(bp.bills.map((b2) => [b2.id, b2.amount]), [["gym", 40], ["rent", 700]]);
  assert.equal(bp.profile.weeklyEveryday, 150, "their own spending money");
  assert.equal(a.profile.weeklyEveryday, 175, "or a share of the household’s");
  assert.equal(a.profile.emergencyFund.target, 500);
  assert.equal(cashEvents(a, "2026-10-31", "2026-11-02").find((e) => e.id === "rent").share, 0.5);
  const byIncome = { ...sep, profile: { ...sep.profile, split: "income" } };
  assert.ok(Math.abs(shareOf(byIncome, "ma") + shareOf(byIncome, "mb") - 1) < 1e-9 && shareOf(byIncome, "ma") > 0.5);
  assert.equal(planFor(house, "mb"), house, "pooled: one plan for everyone");
  assert.equal(planFor(sep, "mb").person, "mb");
  const cmp = compareMoney(sep);
  assert.ok(cmp.pooled.debtFree && cmp.separate.people.length === 2 && cmp.separate.debtFree >= cmp.separate.people[0].debtFree);
  const sepDay = sep.today || sep.profile.asOf;
  assert.deepEqual(
    [cmp.pooled.debtFree, ...cmp.separate.people.map((x) => x.debtFree)],
    [planAhead(sep, sepDay).debtFree, planAhead(a, sepDay).debtFree, planAhead(bp, sepDay).debtFree]
  );
  assert.equal(cmp.separate.debtFree, [cmp.separate.people[0].debtFree, cmp.separate.people[1].debtFree].sort().pop());
  const fullSep = { ...sep, profile: { ...sep.profile, incomes: sep.profile.incomes.map((i) => i.id === "a" ? { ...i, fullAmount: 1500 } : i) } };
  const cmpFull = compareMoney(fullSep, sepDay, (d) => fullPayData(d, sepDay) || d);
  const sooner = (x, y) => y == null || x != null && x <= y;
  const owner = (c) => c.separate.people.find((x) => x.id === "ma");
  assert.ok(sooner(owner(cmpFull).debtFree, owner(cmp).debtFree) && owner(cmpFull).interest < owner(cmp).interest && cmpFull.pooled.interest < cmp.pooled.interest);
  assert.equal(JSON.stringify(compareMoney(fullSep, sepDay)), JSON.stringify(cmp), "the plan itself: the same with full-pay fields or without");
}
section("A paycheck the bank puts in early is planned once");
{
  const wk = {
    today: "2026-11-02",
    utilities: {},
    history: [],
    cardTx: [],
    subscriptions: [],
    notes: [],
    profile: {
      incomes: [{ id: "p", name: "Paycheck", amount: 2300, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-11-04", account: "main" }],
      weeklyEveryday: 500,
      everydayAccount: "main",
      everydayCategories: [],
      roundTo: 10,
      emergencyFund: { target: 2e3, floor: 1500, maxPerPayday: 500, account: "bills", buffer: { amount: 0 } },
      accounts: [{ id: "main", name: "Main", balance: 2270.87, asOf: "2026-11-02" }, { id: "bills", name: "Bills", balance: 313.16, asOf: "2026-11-02" }],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: "2026-11-02"
    },
    debts: [{ id: "card", name: "Card", balance: 3e3, apr: 0.3, payment: 104, dueDay: 5, paidFrom: "bills", balanceAsOf: "2026-11-02" }],
    bills: [{ id: "rent", name: "Rent", amount: 900, dueDays: [6], paidFrom: "bills" }],
    transactions: [{ id: "dep", date: "2026-11-02", description: "EMPLOYER PAID EARLY", amount: 1824.88, category: "Income", account: "main" }]
  };
  const { before, paydays: ep } = paydayPlan(wk, "2026-11-02", 3);
  assert.deepEqual([ep[0].date, ep[0].paidEarly, ep[0].pay, ep[0].checks[0].expected, ep[0].checks[0].cameOn], ["2026-11-04", true, 1824.88, 2300, "2026-11-02"], "the early paycheck is planned on its payday (check-offs stay put), with what came in");
  assert.equal(ep[0].spending, 500, "a week of spending money, from the real payday");
  assert.deepEqual(ep[0].items.map((e) => e.id), ["card", "rent"], "covering the bills until the next payday");
  assert.equal(before.cash, Math.round((2270.87 + 313.16 - 1824.88) * 100) / 100, "and not counted in the cash as well");
  assert.deepEqual([ep[1].date, ep[1].pay, ep[1].paidEarly], ["2026-11-11", 2300, false]);
  assert.ok(!cashEvents(wk, "2026-11-02", "2026-11-10").some((e) => e.kind === "pay"), "not counted again on payday");
  assert.equal(cashEvents(wk, "2026-11-02", "2026-11-11").filter((e) => e.kind === "pay").length, 1);
  assert.equal(paydayPlan({ ...wk, transactions: [] }, "2026-11-02", 1).paydays[0].date, "2026-11-04", "no deposit yet: expected on payday");
  assert.equal(paydayPlan({ ...wk, transactions: [{ ...wk.transactions[0], amount: 300 }] }, "2026-11-02", 1).paydays[0].date, "2026-11-04", "a small deposit isn’t the paycheck");
  assert.equal(paydayPlan({ ...wk, transactions: [{ ...wk.transactions[0], category: "Transfer" }] }, "2026-11-02", 1).paydays[0].checks[0].cameOn, void 0, "a transfer isn’t the paycheck");
  const deposits = [["2026-11-02", 1824.88], ["2026-11-11", 2103.1], ["2026-11-16", 2050], ["2026-11-25", 2200], ["2026-12-02", 2310.5]];
  const later = { ...wk, profile: { ...wk.profile, asOf: "2026-12-03" }, transactions: [
    ...deposits.map(([date, amount], i) => ({ id: `d${i}`, date, description: "EMPLOYER", amount, category: "Income", account: "main" })),
    { id: "move", date: "2026-11-18", description: "From savings", amount: 2300, category: "Transfer", account: "main" },
    { id: "refund", date: "2026-11-23", description: "Refund", amount: 40, category: "Shopping", account: "main" }
  ] };
  const paid = withActualPay(later).profile.incomes[0];
  assert.equal(paid.amount, Math.round((2103.1 + 2200) / 2 * 100) / 100, "the middle of the last 4 paychecks");
  assert.deepEqual([paid.entered, paid.actual.count, paid.actual.lastOn, paid.actual.lastAmount], [2300, 4, "2026-12-02", 2310.5]);
  assert.equal(withActualPay(wk).profile.incomes[0].amount, 1824.88, "one paycheck so far: that one");
  const full = (n) => ({ ...wk, profile: { ...wk.profile, asOf: addDays("2026-11-04", 7 * n) }, transactions: [
    { id: "p0", date: "2026-11-02", description: "EMPLOYER", amount: 1824.88, category: "Income", account: "main" },
    ...Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, date: addDays("2026-11-11", 7 * i), description: "EMPLOYER", amount: 2300, category: "Income", account: "main" }))
  ] });
  assert.deepEqual([1, 2, 3].map((n) => withActualPay(full(n)).profile.incomes[0].amount), [2062.44, 2300, 2300], "one short check stops counting once two full ones are in");
  const bonus = { ...wk, profile: { ...wk.profile, asOf: "2026-11-26" }, transactions: [["2026-11-04", 2300], ["2026-11-11", 2300], ["2026-11-18", 3900], ["2026-11-25", 2300]].map(([date, amount], i) => ({ id: `b${i}`, date, description: "EMPLOYER", amount, category: "Income", account: "main" })) };
  assert.equal(withActualPay(bonus).profile.incomes[0].amount, 2300, "and one bonus check doesn’t raise it");
  assert.equal(withActualPay({ ...wk, transactions: [] }).profile.incomes[0].amount, 2300, "none yet: the amount entered");
  assert.equal(paydayPlan(withActualPay(later), "2026-12-03", 1).paydays[0].pay, paid.amount, "and the plan uses it");
}
section("The Full pay plan and the vacation fund");
{
  const day = "2026-12-03";
  const fp = {
    today: day,
    utilities: {},
    history: [],
    cardTx: [],
    subscriptions: [],
    notes: [],
    transactions: [],
    profile: {
      incomes: [{ id: "p", name: "Paycheck", amount: 1820.47, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-11-04", account: "main", fullAmount: 2148.81, vacation: 436.07 }],
      weeklyEveryday: 500,
      everydayAccount: "main",
      everydayCategories: [],
      roundTo: 10,
      emergencyFund: { target: 2e3, floor: 1500, maxPerPayday: 500, account: "bills", buffer: { amount: 0 } },
      accounts: [{ id: "main", name: "Main", balance: 1096.87, asOf: day }, { id: "bills", name: "Bills", balance: 1807.3, asOf: day }],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: day
    },
    debts: [{ id: "card", name: "Card", balance: 18e3, apr: 0.25, payment: 450, dueDay: 5, paidFrom: "bills", balanceAsOf: day }],
    bills: [{ id: "dues", name: "Club dues", amount: 510, everyMonths: 12, nextDue: "2027-01-01", dueDays: [1], paidFrom: "bills" }]
  };
  const red = fullPayData(fp, day);
  const checks = paychecks(red.profile, day, "2027-04-30");
  assert.deepEqual(
    checks.filter((c) => c.vacationPay).map((c) => [c.date, c.vacationPay, c.amount]),
    [["2027-01-06", 1744.28, 3893.09], ["2027-02-03", 1744.28, 3893.09], ["2027-03-03", 1744.28, 3893.09], ["2027-04-07", 2180.35, 4329.16]]
  );
  assert.ok(checks.filter((c) => !c.vacationPay).every((c) => c.amount === 2148.81), "the rest: a full paycheck each");
  assert.deepEqual(
    [paychecks(red.profile, "2027-01-05", "2027-01-07"), paychecks(red.profile, "2027-03-20", "2027-04-07")].map((l) => l.map((c) => c.vacationPay || 0)),
    [[1744.28], [0, 0, 2180.35]],
    "the same however much of the schedule is asked for"
  );
  assert.equal(fullPayData({ ...fp, profile: { ...fp.profile, incomes: [{ ...fp.profile.incomes[0], fullAmount: null, vacation: null }] } }, day), null, "none entered: no red line");
  const plain = { ...fp, profile: { ...fp.profile, incomes: [{ ...fp.profile.incomes[0], fullAmount: null, vacation: null }] } };
  assert.equal(
    JSON.stringify([paydayPlan(fp, day, 12), debtPlanDaily(fp, day), cashOutlook(fp, day, "2027-01-31")]),
    JSON.stringify([paydayPlan(plain, day, 12), debtPlanDaily(plain, day), cashOutlook(plain, day, "2027-01-31")])
  );
  const planLine = debtPlanDaily(fp, day);
  const redLine = debtPlanDaily(red, day);
  assert.equal(redLine[0].y, planLine[0].y);
  assert.ok(redLine.every((p2) => p2.y <= (planLine.find((q) => q.date === p2.date)?.y ?? 0) + 5e-3), "never above the plan line");
  const end = (l) => l.find((p2) => p2.y <= 0.5)?.date;
  assert.ok(end(redLine) < end(planLine), "and debt-free sooner");
  const lastPay = { ...plain, profile: { ...plain.profile, incomes: [{ ...plain.profile.incomes[0], leadDays: 1 }] }, debts: [{ ...fp.debts[0], balance: 46800, dueDay: 20 }], bills: [] };
  assert.deepEqual(paydayPlan(lastPay, day, 160).debtEvents.slice(-2).map((e) => [e.date, e.what]), [["2027-09-01", "interest"], ["2027-08-31", "Card extra"]]);
  assert.deepEqual(debtPlanDaily(lastPay, day).slice(-2), [{ date: "2027-08-31", y: 0 }, { date: "2027-09-01", y: 0 }]);
  const extra = (data2, d) => paydayPlan(data2, day, 8).paydays.find((p2) => p2.date === d).extras.reduce((s, e) => s + e.amount, 0);
  assert.ok(extra(red, "2027-01-06") - extra(red, "2027-01-13") >= 1700, "the vacation money goes to debt with Jan 6’s paycheck");
  assert.ok(
    paydayPlan(red, day, 8).paydays.filter((p2) => p2.date < "2027-01-01").reduce((s, p2) => s + p2.setAsides.filter((x) => x.name === "Club dues").reduce((t2, x) => t2 + x.amount, 0), 0) > 0,
    "the club dues are saved up for on the paydays before Jan 1"
  );
  const early = { ...red, profile: { ...red.profile, asOf: "2026-12-08" }, transactions: [{ id: "dep", date: "2026-12-07", description: "EMPLOYER", amount: 1820.47, category: "Income", account: "main" }] };
  assert.deepEqual(paydayPlan(early, "2026-12-08", 1).paydays[0].checks.map((c) => [c.date, c.amount, c.cameOn]), [["2026-12-09", 1820.47, "2026-12-07"]]);
  const jan = { ...red, profile: { ...red.profile, asOf: "2027-01-05" }, transactions: [{ id: "dep", date: "2027-01-05", description: "EMPLOYER", amount: 2148.81, category: "Income", account: "main" }] };
  assert.deepEqual(paydayPlan(jan, "2027-01-05", 1).paydays[0].checks.map((c) => [c.date, c.amount, c.expected]), [["2027-01-06", 2148.81, 3893.09]]);
  const small = planAhead({ ...plain, debts: [{ ...fp.debts[0], balance: 600, dueDay: 12 }] }, day);
  assert.deepEqual(small.debtEvents.map((e) => [e.date, e.delta]), [["2026-12-12", -450], ["2026-12-09", -150]]);
  assert.deepEqual([small.paidOff, small.debtFree], [{ card: "2026-12-12" }, "2026-12-12"]);
  const two = { ...plain, debts: [fp.debts[0], { id: "loan", name: "Loan", balance: 900, apr: 0.05, payment: 300, dueDay: 12, paidFrom: "bills", balanceAsOf: day }] };
  const both = planAhead(two, day);
  const lastPayment = (name) => both.debtEvents.filter((e) => e.what === name || e.what === `${name} extra`).map((e) => e.date).sort().pop();
  assert.deepEqual(both.paidOff, { card: lastPayment("Card"), loan: lastPayment("Loan") });
  assert.equal(both.debtFree, [both.paidOff.card, both.paidOff.loan].sort().pop());
  assert.equal(both.debtFree, end(debtPlanDaily(two, day, both)), "the day the line gets to $0");
  const cents = (n) => Math.round(n * 100);
  assert.equal(
    cents(both.interest.card) + cents(both.interest.loan),
    cents(both.debtEvents.filter((e) => e.what === "interest").reduce((t2, e) => t2 + e.delta, 0)),
    "the interest each one is charged adds up to the line’s"
  );
  assert.equal(planAhead({ ...plain, debts: [{ ...fp.debts[0], balance: 0 }] }, day).debtFree, day, "nothing owed: debt-free today");
  assert.equal(planAhead({ ...plain, debts: [{ ...fp.debts[0], balance: 4e5 }] }, day).debtFree, null, "not within about 6 years: no date");
  const redAhead = planAhead(red, day);
  assert.equal(redAhead.debtFree, end(redLine));
  assert.ok(redAhead.paidOff.card < planAhead(fp, day).paidOff.card, "paid off sooner with full pay");
  const table = monthByMonth(two, both, day);
  assert.deepEqual([table[0].month, table.at(-1).month], [day.slice(0, 7), both.debtFree.slice(0, 7)]);
  for (const id of ["card", "loan"]) {
    const gone2 = both.paidOff[id].slice(0, 7);
    assert.ok(table.every((r2) => (r2.month < gone2 ? r2.balances[id] > 0 : r2.balances[id] === 0) && !!r2.paid[id] === (r2.month === gone2)), `${id}: gone in ${gone2}`);
  }
  const line2 = debtPlanDaily(two, day, both);
  const atEnd = (m) => line2.filter((p2) => p2.date <= `${m}-31`).at(-1).y;
  assert.ok(table.every((r2) => Math.abs(r2.total - atEnd(r2.month)) < 0.015), "month-end totals are the line’s");
  assert.ok(table.every((r2) => {
    const p2 = both.paydays.filter((x) => x.date <= `${r2.month}-31`).at(-1);
    return !p2 || r2.ef === Math.max(0, p2.efHave);
  }));
  const order = (ds) => payoffOrder(ds).map((d) => d.id);
  assert.deepEqual(order([{ id: "a", apr: 0.1, balance: 50 }, { id: "b", apr: 0.3, balance: 900 }, { id: "c", apr: 0.1, balance: 20 }, { id: "d", apr: 0.5, balance: 0 }]), ["b", "c", "a"]);
  assert.deepEqual(order([{ id: "a", apr: 0.1, balance: 50, payBefore: "b" }, { id: "b", apr: 0.3, balance: 900 }]), ["a", "b"]);
  assert.equal(Math.round(monthlyIncome(red.profile)), Math.round((2148.81 + 436.07) * 52 / 12));
  assert.equal(monthlyIncome(fp.profile), monthlyIncome(plain.profile));
  const fundDues = { ...fp, bills: [{ ...fp.bills[0], fromVacation: true }], profile: { ...fp.profile, incomes: [{ ...fp.profile.incomes[0], vacationKeep: 650 }] } };
  const noDues = { ...fp, bills: [] };
  assert.equal(
    JSON.stringify([paydayPlan(fundDues, day, 12).paydays, cashOutlook(fundDues, day, "2027-01-31"), debtPlanDaily(fundDues, day), budget(fundDues).bills]),
    JSON.stringify([paydayPlan(noDues, day, 12).paydays, cashOutlook(noDues, day, "2027-01-31"), debtPlanDaily(noDues, day), budget(noDues).bills])
  );
  assert.ok(paydayPlan(fp, day, 4).paydays.some((p2) => p2.setAsides.some((x) => x.name === "Club dues")), "(paid from the accounts, they were set aside for)");
  const redDues = fullPayData(fundDues, day);
  const back = (data2, to) => paychecks(data2.profile, day, to).filter((c) => c.vacationPay).map((c) => [c.date, c.vacationPay]);
  assert.deepEqual(back(redDues, "2027-04-30"), [["2027-01-06", 1234.28], ["2027-02-03", 1744.28], ["2027-03-03", 1744.28], ["2027-04-07", 2180.35]]);
  assert.deepEqual(back(redDues, "2028-02-29").filter(([d]) => d >= "2028-01-01"), [["2028-01-05", 2180.35 - 510], ["2028-02-02", 1744.28]].map(([d, a]) => [d, Math.round(a * 100) / 100]));
  assert.deepEqual(paychecks(redDues.profile, "2027-01-05", "2027-01-07").map((c) => c.vacationPay), [1234.28], "the same however much of the schedule is asked for");
  assert.deepEqual(budget(redDues).bills, budget(red).bills, "on Full pay the vacation money counts, and so do the bills it pays");
  const keepOnly = fullPayData({ ...fundDues, bills: [] }, day);
  assert.deepEqual(back(keepOnly, "2027-04-30"), back(red, "2027-04-30"));
  const bigBill = fullPayData({ ...fundDues, bills: [{ ...fundDues.bills[0], amount: 2500 }] }, day);
  assert.deepEqual(back(bigBill, "2027-03-31"), [["2027-02-03", 1744.28 - 755.72], ["2027-03-03", 1744.28]].map(([d, a]) => [d, Math.round(a * 100) / 100]));
  const inFund = paychecks({ incomes: [{ ...fp.profile.incomes[0], vacationFrom: null }] }, addDays(day, 1), "2027-11-30").length * 436.07;
  assert.equal(Math.round(back(bigBill, "2027-12-31").reduce((t2, [, a]) => t2 + a, 0) * 100), Math.round((inFund - 2500) * 100));
  assert.deepEqual(back(bigBill, "2028-02-29").filter(([d]) => d >= "2028-01-01"), [["2028-02-02", Math.round((5 * 436.07 + 4 * 436.07 - 2500) * 100) / 100]]);
}
section("Chart ranges");
{
  const t2 = (s) => Date.parse(s + "T00:00:00Z");
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const win = (days, earliest, latest = "2028-11-01") => {
    const w = chartWindow(days, t2("2026-12-03"), t2(earliest), t2(latest));
    return [day(w.lo), day(w.hi), w.min / 864e5, w.max / 864e5];
  };
  assert.deepEqual(win(7, "2026-10-28"), ["2026-11-26", "2026-12-10", -29, 692]);
  assert.deepEqual(win(30, "2026-10-28"), ["2026-11-03", "2027-01-02", -6, 669]);
  assert.deepEqual(win(91, "2026-10-28"), ["2026-10-28", "2027-04-28", 0, 553]);
  assert.deepEqual(win(365, "2026-10-28"), ["2026-10-28", "2028-10-27", 0, 5]);
  assert.deepEqual(win(null, "2026-10-28"), ["2026-10-28", "2028-11-01", 0, 0], "All: everything");
  assert.deepEqual(win(91, "2026-01-01"), ["2026-09-03", "2027-03-04", -245, 608], "with history longer than the range: today in the middle");
  assert.deepEqual(win(7, "2026-12-03"), ["2026-12-03", "2026-12-17", 0, 685], "no history yet: from today");
  assert.deepEqual(win(91, "2026-10-28", "2026-12-03"), ["2026-10-28", "2027-04-28", 0, 0], "no plan: the empty days are on the right");
}
section("Bills and debt payments as they go out of linked accounts");
{
  const base = {
    today: "2026-11-03",
    utilities: { gas: { name: "Gas", payMonthOffset: 1, months: { "2026-09": { amount: 120, actual: false } } } },
    history: [],
    cardTx: [],
    subscriptions: [],
    notes: [],
    profile: {
      incomes: [{ id: "p", name: "Paycheck", amount: 2e3, frequency: "weekly", weekday: "Friday", firstPayDate: "2026-10-02", account: "main" }],
      weeklyEveryday: 300,
      everydayAccount: "main",
      everydayCategories: [],
      roundTo: 1,
      emergencyFund: { target: 1e3, floor: 500, maxPerPayday: 200, account: "main", buffer: { amount: 0 } },
      accounts: [{ id: "main", name: "Main", balance: 3e3, asOf: "2026-11-03" }],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: "2026-11-03"
    },
    bills: [
      { id: "net", name: "Cableco Netlink", amount: 90, dueDays: [5], paidFrom: "main" },
      { id: "trash", name: "Valley Waste", amount: 30, dueDays: [20], paidFrom: "main", estimated: true },
      { id: "gas", name: "River Gas", amount: 120, dueDays: [16], paidFrom: "main", utility: "gas" },
      { id: "phone", name: "Wavecell", amount: 60, dueDays: [12], paidFrom: "main" }
    ],
    debts: [
      { id: "store", name: "Store card", lender: "Northgate", balance: 3e3, balanceAsOf: "2026-11-01", apr: 0.3, payment: 105, minimum: 104, dueDay: 2, autopay: true, paidFrom: "main" },
      { id: "visa", name: "Shop Visa", lender: "Pinnacle", balance: 7e3, balanceAsOf: "2026-11-03", link: "acc-visa", apr: 0.26, payment: 79, minimum: 79, dueDay: 8, autopay: false, paidFrom: "main", lastPayment: { amount: 79, date: "2026-11-01" } }
    ],
    transactions: [
      { id: "a", date: "2026-10-05", account: "main", description: "CABLECO CABLE COMM", amount: -95, category: "Utilities" },
      { id: "b", date: "2026-11-02", account: "main", description: "CABLECO CABLE COMM", amount: -95, category: "Utilities" },
      { id: "c", date: "2026-10-19", account: "main", description: "VALLEY WASTE TRASH", amount: -44.7, category: "Utilities" },
      { id: "d", date: "2026-10-16", account: "main", description: "RIVER GAS OF WA", amount: -36, category: "Utilities" },
      { id: "e", date: "2026-10-12", account: "main", description: "WAVECELL WIRELESS", amount: -160, category: "Utilities" },
      { id: "f", date: "2026-11-02", account: "main", description: "NORTHGATE BANK PAYMENT", amount: -104, category: "Debt payment" },
      { id: "g", date: "2026-10-25", account: "main", description: "NORTHGATE STORE PURCHASE", amount: -60, category: "Shopping" }
    ]
  };
  const r2 = withActualBills(base);
  const bill2 = (id) => r2.bills.find((b2) => b2.id === id);
  assert.equal(bill2("net").amount, 95, "a bill’s amount becomes what it really cost");
  assert.deepEqual(bill2("net").paidOn, { "2026-11-05": { date: "2026-11-02", amount: 95 } }, "and paid ahead of its due date it’s marked paid");
  assert.ok(!cashEvents(r2, "2026-11-03", "2026-11-30").some((e) => e.id === "net"), "so it isn’t planned again");
  assert.ok(cashEvents(r2, "2026-11-03", "2026-12-31").some((e) => e.id === "net" && e.date === "2026-12-05" && e.amount === -95), "next month is, at the real amount");
  assert.equal(bill2("trash").amount, 44.7, "a guessed amount gets the real one");
  assert.equal(bill2("phone").amount, 60, "a payment far off a fixed amount isn’t taken for the bill");
  assert.deepEqual(r2.utilities.gas.months["2026-09"], { amount: 36, actual: true, estimate: 120 }, "the month that was paid gets the real bill (and keeps its estimate)");
  assert.equal(r2.utilities.gas.level, 0.767, "one real bill at 30% of its estimate moves the months ahead a third of the way");
  assert.equal(bill2("gas").amount, 92.04, "and the monthly average the budget uses with them");
  const store = r2.debts.find((d) => d.id === "store");
  assert.equal(store.balance, 2896, "a payment from a linked account comes off a card that can’t link");
  assert.deepEqual(store.paidSince, [{ date: "2026-11-02", amount: 104 }]);
  assert.equal(store.payment, 104, "autopay plans what it took last time (not under the minimum)");
  assert.ok(!r2.debts.find((d) => d.id === "store").paidSince.some((p2) => p2.amount === 60), "a purchase isn’t a payment");
  const visa = r2.debts.find((d) => d.id === "visa");
  assert.equal(visa.balance, 7e3, "a linked card’s balance comes from the bank as is");
  assert.deepEqual(visa.paidOn, { "2026-11-08": { date: "2026-11-01", amount: 79 } }, "and its own payment record marks the next payment made");
  assert.ok(!cashEvents(r2, "2026-11-03", "2026-11-30").some((e) => e.id === "visa"), "so it isn’t planned again");
  assert.deepEqual(withActualBills({ ...base, transactions: [] }).bills.map((b2) => b2.amount), [90, 30, 120, 60], "nothing came out yet: as entered");
  const loan = { id: "car", name: "Car loan", lender: "Valley CU", type: "loan", balance: 2e4, balanceAsOf: "2026-09-30", apr: 0.073, aprSource: "actual", payment: 400, minimum: 400, dueDay: 15, autopay: true, paidFrom: "main" };
  const loanPay = (id, date) => ({ id, date, account: "main", description: "VALLEY CU LOAN PMT", amount: -400, category: "Debt payment" });
  const car = (extra = {}, tx = [loanPay("l1", "2026-10-15"), loanPay("l2", "2026-11-16")]) => withActualBills({ ...base, profile: { ...base.profile, asOf: "2026-11-20" }, debts: [{ ...loan, ...extra }], transactions: tx }).debts[0];
  const c1 = car();
  assert.deepEqual([c1.balance, c1.interestSince, c1.workedOutTo, c1.balanceRead], [19446.21, 246.21, "2026-11-16", 2e4], "a loan’s payments since its statement pay its daily interest first");
  assert.equal(c1.paidSince.length, 2);
  assert.equal(car({ autopay: false }, [loanPay("l0", "2026-09-16"), loanPay("l1", "2026-10-15"), loanPay("l2", "2026-11-16")]).balance, 19442.18);
  assert.equal(car({ autopay: false }).balance, 19385.82);
  for (const extra of [{ aprSource: "estimate" }, { type: "card" }, { apr: 0 }]) {
    const c = car(extra);
    assert.deepEqual([c.balance, c.interestSince, c.workedOutTo], [19200, void 0, void 0], JSON.stringify(extra));
  }
  assert.equal(car({}, []).balance, 2e4);
  const stale = (d, day) => reminders({ ...base, debts: [d], profile: { ...base.profile, asOf: day } }, day).updates.filter((u) => u.startsWith("Car loan"));
  assert.deepEqual(stale(c1, "2026-12-09"), []);
  assert.equal(stale(c1, "2026-12-21").length, 1);
  assert.equal(stale(car({ aprSource: "estimate" }), "2026-12-09").length, 1, "one only less its payments still asks");
  const orchardCard = { id: "ac", name: "Orchard Card", lender: "Orchard Bank", type: "card", balance: 8e3, balanceAsOf: "2026-12-09", apr: 0.23, payment: 215, minimum: 215, dueDay: "last", statementDay: "last", autopay: true, paidFrom: "main" };
  const acPay = (id, date, amount) => ({ id, date, account: "main", description: "ORCHARDCARD OBANK PAYMENT", amount: -amount, category: "Debt payment" });
  const acTx = [acPay("k1", "2026-11-30", 226), acPay("k2", "2026-12-07", 300)];
  const ac = (extra = {}, tx = acTx, asOf2 = "2026-12-09") => {
    const data2 = withActualBills({ ...base, profile: { ...base.profile, asOf: asOf2, accounts: base.profile.accounts.map((a) => ({ ...a, live: true })) }, debts: [{ ...orchardCard, ...extra }], transactions: tx });
    return { d: data2.debts[0], due: cashEvents(data2, asOf2, addDays(asOf2, 60)).filter((e) => e.id === "ac").map((e) => e.date) };
  };
  const a1 = ac();
  assert.deepEqual(a1.d.paidOn, { "2026-12-31": { date: "2026-12-07", amount: 300 } }, "the minimum paid after the statement is the month’s autopay");
  assert.deepEqual(a1.due, ["2027-01-31"], "so Dec 31 plans nothing, and Jan 31 the minimum again");
  assert.deepEqual([ac({}, acTx, "2027-01-02").d.late, ac({}, acTx.slice(0, 1), "2027-01-02").d.late], [void 0, [{ date: "2026-12-31" }]], "and in January it isn’t late");
  for (const [extra, tx] of [[{}, [acTx[0], acPay("k2", "2026-12-07", 100)]], [{}, [acPay("k0", "2026-11-25", 300)]], [{ statementDay: void 0 }], [{ payment: 300 }]]) {
    assert.deepEqual(ac(extra, tx).due, ["2026-12-31", "2027-01-31"], JSON.stringify([extra, tx?.map((t2) => t2.date)]));
  }
}
section("The bank a step behind: payments due that haven't come out yet");
{
  const day = "2026-11-03";
  const base = {
    today: day,
    utilities: {},
    history: [],
    cardTx: [],
    subscriptions: [],
    notes: [],
    profile: {
      incomes: [{ id: "p", name: "Paycheck", amount: 1824.88, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-10-07", account: "main" }],
      weeklyEveryday: 500,
      everydayAccount: "main",
      everydayCategories: ["Home improvement", "Gas stations"],
      weekStart: "Monday",
      roundTo: 1,
      emergencyFund: { target: 2e3, floor: 500, maxPerPayday: 500, account: "bills", buffer: { amount: 0 } },
      accounts: [
        { id: "main", name: "Checking 1111", balance: 2270.87, asOf: day, live: true },
        { id: "bills", name: "Checking 2222", balance: 313.16, asOf: day, live: true }
      ],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: day
    },
    bills: [
      { id: "netlink", name: "Cableco Netlink", amount: 90, dueDays: [5], autopay: true, paidFrom: "bills" },
      { id: "water", name: "WA Lakeside Water", amount: 76.12, dueDays: [1], paidFrom: "bills" },
      { id: "streamco", name: "StreamCo", amount: 18.72, dueDays: [2], autopay: true, paidFrom: "main" }
    ],
    debts: [
      { id: "buildmart", name: "Buildmart card", lender: "Northgate", balance: 2958.04, balanceAsOf: "2026-11-01", apr: 0.2915, payment: 104, minimum: 104, dueDay: 2, autopay: true, paidFrom: "bills" },
      // Balance read on its due day, after the card took the autopay.
      { id: "shopnow", name: "Shopnow Visa", lender: "Pinnacle", balance: 6953.39, balanceAsOf: "2026-11-02", apr: 0.2449, payment: 79, minimum: 79, dueDay: 2, autopay: true, paidFrom: "main" },
      // Paid by a bank transfer that never names it.
      { id: "boat", name: "Fishing boat", lender: "Harbor Bank", balance: 3620, balanceAsOf: "2026-10-28", apr: 0.0875, payment: 120, minimum: 98.7, dueDay: 1, autopay: true, paidFrom: "bills" }
    ],
    transactions: [
      { id: "l1", date: "2026-10-05", account: "bills", description: "BUILDMART", amount: -105, category: "Home improvement", edited: false },
      { id: "x1", date: "2026-10-05", account: "bills", description: "CABLECO-NETLINK", amount: -90, category: "Utilities" },
      { id: "w1", date: "2026-10-01", account: "bills", description: "WA LAKESIDE WATER", amount: -76.12, category: "Utilities" },
      { id: "c1", date: "2026-10-05", account: "main", description: "PINNACLE CREDIT CRD AUTOPAY", amount: -64, category: "Debt payment" },
      { id: "t1", date: "2026-10-01", account: "bills", description: "TO LOAN 1234", amount: -120, category: "Transfer" },
      { id: "s1", date: "2026-11-02", account: "main", description: "BUILDMART #1234", amount: -45.67, category: "Home improvement" },
      { id: "g1", date: "2026-11-02", account: "main", description: "Quick Fuel", amount: -87.65, category: "Gas stations" }
    ]
  };
  const behind = withActualBills(base);
  const debt2 = (r2, id) => r2.debts.find((d) => d.id === id);
  const bill2 = (r2, id) => r2.bills.find((b2) => b2.id === id);
  assert.deepEqual(debt2(behind, "buildmart").late, [{ date: "2026-11-02" }], "an autopay due yesterday that the bank hasn’t shown is still on its way");
  assert.deepEqual(debt2(behind, "shopnow").late, [{ date: "2026-11-02", cardPaid: true }], "a card that already took it: still coming out of the bank");
  assert.equal(debt2(behind, "boat").late, void 0, "one whose payments never show by name can’t be told apart, so it isn’t");
  assert.deepEqual(bill2(behind, "water").late, [{ date: "2026-11-01" }], "a bill paid by hand and not paid yet");
  assert.equal(bill2(behind, "netlink").late, void 0, "a bill not due yet isn’t late");
  assert.equal(bill2(behind, "streamco").late, void 0, "a bill the bank has never shown isn’t either");
  assert.equal(behind.transactions.find((t2) => t2.id === "l1").category, "Debt payment", "the card payment the bank filed as shopping counts as a payment");
  assert.equal(behind.transactions.find((t2) => t2.id === "s1").category, "Home improvement", "shopping at the store stays shopping");
  const ev = cashEvents(behind, day, "2026-11-14");
  const late = ev.filter((e) => e.late);
  assert.deepEqual(
    late.map((e) => [e.id, e.date, e.amount, e.account]),
    [["buildmart", "2026-11-04", -104, "bills"], ["shopnow", "2026-11-04", -79, "main"], ["water", "2026-11-04", -76.12, "bills"]],
    "they go out first thing, from their accounts"
  );
  assert.equal(ev[0].balance, 2480.03, "so the cash counts them");
  assert.ok(ev.some((e) => e.id === "netlink" && e.date === "2026-11-05"), "Netlink is still planned on its due date");
  assert.ok(!cashEvents(behind, "2026-11-04", "2026-11-14").some((e) => e.late), "and only in the window that starts at the balances");
  assert.equal(cashEvents(behind, "2026-10-31", "2026-11-14").filter((e) => e.id === "buildmart" && e.date <= "2026-11-04").length, 1, "a window starting before the due date plans it there, once");
  const plan2 = paydayPlan(behind, day, 2);
  assert.deepEqual(plan2.before.items.filter((e) => e.late).map((e) => e.id), ["buildmart", "shopnow", "water"], "the plan pays them from the cash before payday");
  assert.ok(
    plan2.debtEvents.some((e) => e.what === "Buildmart card" && e.delta === -104) && !plan2.debtEvents.some((e) => e.what === "Shopnow Visa" && e.date === "2026-11-04"),
    "and takes them off the debt, unless the card already did"
  );
  const due = reminders(behind, day);
  assert.ok(due.due.some((e) => e.id === "water" && e.late), "the due list has the late bill");
  assert.match(reminderText(due), /Was due Sun, Nov 1: WA Lakeside Water \$76\.12, not paid yet/);
  assert.ok(!reminders(behind, day, { once: true }).due.some((e) => e.id === "water"), "it buzzes once, the day after it was due");
  assert.ok(reminders(behind, "2026-11-02", { once: true }).due.length >= 0);
  assert.equal(debt2(withActualBills({ ...base, profile: { ...base.profile, accounts: base.profile.accounts.map((a) => ({ ...a, live: false })) } }), "buildmart").late, void 0);
  assert.equal(debt2(withActualBills({ ...base, debts: base.debts.map((d) => d.id === "buildmart" ? { ...d, minimum: 0 } : d) }), "buildmart").late, void 0);
  const handSet = withActualBills({ ...base, transactions: base.transactions.map((t2) => t2.id === "l1" ? { ...t2, edited: true } : t2) });
  assert.equal(handSet.transactions.find((t2) => t2.id === "l1").category, "Home improvement");
  assert.equal(debt2(handSet, "buildmart").late, void 0, "and with no payment seen before, it isn’t looked for");
  const linked = withActualBills({ ...base, debts: base.debts.map((d) => d.id === "shopnow" ? { ...d, link: "acc-shopnow", balanceAsOf: day, lastPayment: { amount: 79, date: "2026-11-02" } } : d) });
  assert.deepEqual(debt2(linked, "shopnow").late, [{ date: "2026-11-02", cardPaid: true }]);
  const caught = withActualBills({
    ...base,
    profile: { ...base.profile, accounts: [{ ...base.profile.accounts[0], balance: 2148.87 }, { ...base.profile.accounts[1], balance: 109.16 }] },
    transactions: [
      ...base.transactions,
      { id: "l2", date: "2026-11-03", account: "bills", description: "BUILDMART", amount: -104, category: "Home improvement" },
      { id: "x2", date: "2026-11-03", account: "bills", description: "CABLECO-NETLINK", amount: -90, category: "Utilities" },
      { id: "c2", date: "2026-11-03", account: "main", description: "PINNACLE CREDIT CR", amount: -79, category: "Debt payment" }
    ]
  });
  assert.equal(debt2(caught, "buildmart").late, void 0, "once the bank shows it, it’s not on its way anymore");
  assert.equal(debt2(caught, "buildmart").balance, 2854.04, "and it comes off the card");
  assert.equal(debt2(caught, "shopnow").late, void 0);
  assert.equal(debt2(caught, "shopnow").balance, 6953.39, "an autopay already in the balance read on its due day doesn’t come off twice");
  assert.deepEqual(bill2(caught, "netlink").paidOn, { "2026-11-05": { date: "2026-11-03", amount: 90 } }, "Netlink paid two days early is marked paid");
  const ev2 = cashEvents(caught, day, "2026-11-14");
  assert.ok(!ev2.some((e) => e.id === "netlink" && e.date === "2026-11-05"), "and not planned again");
  assert.deepEqual(ev2.filter((e) => e.late).map((e) => e.id), ["water"], "the water bill still isn’t paid");
  assert.equal(ev2[0].balance, 2181.91, "the cash is what the bank says, less what’s still to go");
  const week = spendingWeek(caught, day);
  assert.ok(!week.tx.some((t2) => t2.id === "l2") && week.tx.some((t2) => t2.id === "s1"), "the card payment isn’t spending money; the store purchase is");
  assert.equal(week.spent, 133.32);
}
section("Payday steps checked off before the bank shows them");
{
  const day = "2026-11-03";
  const base = {
    today: day,
    utilities: {},
    history: [],
    subscriptions: [],
    notes: [],
    cardTx: [],
    profile: {
      incomes: [{ id: "p", name: "Paycheck", amount: 1824.88, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-10-07", account: "main" }],
      weeklyEveryday: 500,
      everydayAccount: "main",
      everydayCategories: ["Home improvement"],
      weekStart: "Wednesday",
      roundTo: 10,
      emergencyFund: { target: 2e3, floor: 500, maxPerPayday: 500, account: "bills", buffer: { amount: 0 } },
      accounts: [
        { id: "main", name: "Checking 1111", balance: 2180.51, asOf: day, live: true },
        { id: "bills", name: "Checking 2222", balance: 109.16, asOf: day, live: true }
      ],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: day
    },
    bills: [{ id: "water", name: "WA Lakeside Water", amount: 76.12, dueDays: [9], paidFrom: "bills" }],
    debts: [
      { id: "buildmart", name: "Buildmart card", lender: "Northgate", balance: 2958.04, balanceAsOf: "2026-11-01", apr: 0.2915, payment: 104, minimum: 104, dueDay: 2, autopay: true, paidFrom: "bills" },
      { id: "van", name: "Van", lender: "Summit", balance: 3e4, balanceAsOf: "2026-10-28", apr: 0.07, payment: 565, minimum: 560, dueDay: 15, autopay: true, paidFrom: "bills" }
    ],
    transactions: [
      { id: "pay", date: "2026-11-02", account: "main", description: "PAYROLL PAID EARLY", amount: 1824.88, category: "Income" },
      { id: "l1", date: "2026-11-03", account: "bills", description: "BUILDMART", amount: -104, category: "Home improvement" }
    ]
  };
  const plain = withActualBills(withActualPay(base));
  const checks = { "2026-11-04": {
    "xfer-bills": { amount: 850, from: "main", to: "bills", since: "2026-11-01", on: day },
    "extra-buildmart": { amount: 140, from: "bills", to: "buildmart", since: "2026-11-01", on: day }
  } };
  const r2 = withDoneSteps({ ...plain, checks });
  const acct2 = (x, id) => x.profile.accounts.find((a) => a.id === id);
  const debt2 = (x, id) => x.debts.find((d) => d.id === id);
  assert.equal(acct2(r2, "main").balance, 1330.51, "the $850 moved out of 1111 shows right away");
  assert.equal(acct2(r2, "bills").balance, 819.16, "and into 2222, less the $140 Buildmart payment");
  assert.equal(debt2(r2, "buildmart").balance, 2714.04, "the payment comes off the card too");
  assert.deepEqual(acct2(r2, "bills").notYet.map((x) => x.amount), [850, -140]);
  assert.equal(withDoneSteps(plain), plain, "nothing checked off: nothing changes");
  const p0 = paydayPlan(plain, day, 3);
  const p1 = paydayPlan(r2, day, 3);
  assert.ok(p0.paydays[0].paidEarly && p0.paydays[0].extras[0].id === "buildmart", "the paycheck came early; its plan has extra for the Buildmart card");
  assert.equal(p1.before.cash, p0.before.cash, "the cash before payday doesn’t count the payday’s own extra payment");
  assert.deepEqual(p1.paydays[0].extras.map((x) => [x.id, x.amount, x.done]), p0.paydays[0].extras.map((x) => [x.id, x.amount, 140]), "that payday still has the same extra, $140 of it done");
  assert.deepEqual(p1.paydays[0].transfers.map((t2) => t2.total), p0.paydays[0].transfers.map((t2) => t2.total), "and its transfers stay as they were");
  assert.deepEqual(p1.paydays.slice(1).map((p2) => p2.extras), p0.paydays.slice(1).map((p2) => p2.extras), "later paydays are the same");
  const extraOn = (plan2) => plan2.debtEvents.filter((e) => e.date === "2026-11-04" && e.what === "Buildmart card extra").reduce((t2, e) => t2 + e.delta, 0);
  assert.equal(Math.round((extraOn(p1) - extraOn(p0)) * 100) / 100, 140, "and the $140 already paid doesn’t come off the card again");
  const chart0 = cashPlanDaily(plain, day, "2026-11-20");
  const chart1 = cashPlanDaily(r2, day, "2026-11-20");
  assert.equal(chart1[0].y, Math.round((chart0[0].y - 140) * 100) / 100, "today’s cash has the payment out already");
  assert.deepEqual(chart1.slice(1).map((x) => x.y), chart0.slice(1).map((x) => x.y), "and from payday on the cash plan is the same either way");
  assert.equal(debtPlanDaily(r2, day).find((x) => x.date === "2026-11-20").y, debtPlanDaily(plain, day).find((x) => x.date === "2026-11-20").y, "so does the debt plan");
  const outlook = cashOutlook(r2, day, "2026-11-20");
  const sw = spendingWeek(r2, day);
  assert.deepEqual([sw.start, sw.end, sw.cameIn], ["2026-11-02", "2026-11-10", "2026-11-02"], "an early paycheck starts its week of spending money the day it comes in");
  assert.ok(p1.paydays[0].weekStarted && p1.before.spendLeft === 0);
  const left = sw.left;
  assert.ok(left > 0 && outlook[0].kind === "spending" && outlook[0].date === day && outlook[0].amount === -left, "what’s left of this week’s spending money comes off today");
  assert.equal(outlook[0].balance, Math.round((acct2(r2, "main").balance + acct2(r2, "bills").balance - left) * 100) / 100);
  assert.deepEqual(outlook.filter((e) => e.kind === "spending" && e.date > day).map((e) => [e.date, e.amount]), p1.paydays.filter((p2) => p2.date <= "2026-11-20" && !p2.weekStarted).map((p2) => [p2.date, -p2.spending]), "each later payday’s spending money comes off on payday");
  assert.ok(!outlook.some((e) => e.kind === "extra" && e.date === "2026-11-04" && e.id === "buildmart" && e.amount === -140), "an extra payment already made isn’t in it again");
  const endOf = (d) => outlook.filter((e) => e.date <= d).pop().balance;
  for (const pt of chart1.filter((x) => x.date > day)) assert.equal(endOf(pt.date), pt.y, `the running balance matches the cash plan on ${pt.date}`);
  assert.ok(cashEvents(r2, day, "2026-11-20").every((e) => e.kind !== "spending"), "the bills-only list the plans use is unchanged");
  const later = withActualBills(withActualPay({
    ...base,
    profile: { ...base.profile, accounts: [{ ...base.profile.accounts[0], balance: 1330.51 }, { ...base.profile.accounts[1], balance: 819.16 }] },
    transactions: [
      ...base.transactions,
      { id: "x1", date: "2026-11-03", account: "main", description: "TO CHECKING 2222", amount: -850, category: "Transfer" },
      { id: "x2", date: "2026-11-03", account: "bills", description: "FROM CHECKING 1111", amount: 850, category: "Transfer" },
      { id: "l2", date: "2026-11-04", account: "bills", description: "BUILDMART", amount: -140, category: "Home improvement" }
    ]
  }));
  const r22 = withDoneSteps({ ...later, checks });
  assert.deepEqual([acct2(r22, "main").balance, acct2(r22, "bills").balance], [1330.51, 819.16], "once the bank shows them, its balances are used as they are");
  assert.ok(!acct2(r22, "main").notYet && !acct2(r22, "bills").notYet);
  assert.equal(debt2(r22, "buildmart").balance, 2714.04, "the payment the bank shows comes off the card once");
  assert.equal(r22.transactions.find((t2) => t2.id === "l2").category, "Debt payment", "and isn’t spending money");
  assert.equal(paydayPlan(r22, day, 3).before.cash, p0.before.cash, "the plan still counts it once");
  const viaXfer = withMoneySent(withActualBills(withActualPay({ ...later, transactions: [
    ...base.transactions,
    ...later.transactions.filter((t2) => t2.id.startsWith("x")),
    { id: "l3", date: "2026-11-04", account: "bills", description: "ONLINE TRANSFER", amount: -140, category: "Transfer", source: "plaid" }
  ] })));
  const l3 = withDoneSteps({ ...viaXfer, checks }).transactions.find((t2) => t2.id === "l3");
  assert.deepEqual([l3.category, l3.forDebt], ["Debt payment", "buildmart"], "a checked-off extra payment the bank called a transfer is that debt’s payment");
  assert.deepEqual([withMoneySent(later).transactions.find((t2) => t2.id === "x1").category, withMoneySent(later).transactions.find((t2) => t2.id === "x2").category], ["Transfer", "Transfer"], "(the move between checking accounts stays a transfer)");
  assert.equal(acct2(withDoneSteps({ ...plain, profile: { ...plain.profile, asOf: "2026-11-10" }, checks }), "main").balance, 1330.51, "still counted the week after its payday");
  assert.equal(acct2(withDoneSteps({ ...plain, profile: { ...plain.profile, asOf: "2026-11-12" }, checks }), "main").balance, 2180.51);
  const old = withDoneSteps({ ...plain, checks: { "2026-11-04": { "xfer-bills": 850, "extra-buildmart": 140 } } });
  assert.deepEqual([acct2(old, "main").balance, acct2(old, "bills").balance, debt2(old, "buildmart").balance], [1330.51, 819.16, 2714.04], "older check-offs count the same way");
  assert.equal(paydayPlan(old, day, 3).before.cash, p0.before.cash);
}
section("ATM fees are spending money");
{
  const cat = makeCategorizer({ "atm fee": "Fees" }, []);
  const plain = makeCategorizer({}, [{ description: "ATM FEE", category: "Fees" }]);
  assert.equal(makeCategorizer()({ name: "ATM Fee", category: "BANK_FEES", detailed: "BANK_FEES_ATM_FEES" }), "Cash", "an ATM fee is filed with the cash");
  assert.equal(makeCategorizer()({ name: "NON-NETWORK ATM FEE", category: "BANK_FEES", detailed: "BANK_FEES_OTHER_BANK_FEES" }), "Cash", "whatever the bank calls it");
  assert.equal(plain({ name: "ATM FEE", category: "BANK_FEES" }), "Cash", "even if an earlier one was filed as Fees");
  assert.equal(makeCategorizer()({ name: "OVERDRAFT FEE", category: "BANK_FEES", detailed: "BANK_FEES_OVERDRAFT_FEES" }), "Fees", "other bank fees stay fees");
  assert.equal(cat({ name: "ATM FEE", category: "BANK_FEES" }), "Fees", "a rule someone made still wins");
  const fdb = sqlite(new DatabaseSync(":memory:"));
  await ensureSchema(fdb);
  await fdb.batch([upsertTxSql([
    { id: "f1", account: "main", date: "2026-11-02", description: "ATM FEE", amount: -3, category: "Fees", source: "plaid" },
    { id: "f2", account: "main", date: "2026-11-02", description: "ATM FEE", amount: -3, category: "Fees", source: "plaid", edited: 1 },
    { id: "f3", account: "main", date: "2026-11-02", description: "OVERDRAFT FEE", amount: -35, category: "Fees", source: "plaid" }
  ])]);
  await upgradeData(fdb);
  const byId = Object.fromEntries((await fdb.all("SELECT id, category FROM tx")).map((r2) => [r2.id, r2.category]));
  assert.deepEqual(byId, { f1: "Cash", f2: "Fees", f3: "Fees" }, "stored ATM fees become spending money; a hand-set category and other fees stay");
  await fdb.run("UPDATE tx SET category = 'Fees' WHERE id = 'f1'");
  await upgradeData(fdb);
  assert.equal((await fdb.first("SELECT category FROM tx WHERE id = 'f1'")).category, "Fees", "and only once");
}
section("Bills follow the bank: new prices, new monthly charges, unexpected expenses");
{
  const day = "2026-11-03";
  const base = {
    today: day,
    utilities: {},
    history: [],
    subscriptions: [],
    notes: [],
    cardTx: [],
    profile: {
      incomes: [{ id: "p", name: "Paycheck", amount: 1824.88, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-10-07", account: "main" }],
      weeklyEveryday: 500,
      everydayAccount: "main",
      everydayCategories: ["Dining out", "Gas stations", "Cash"],
      roundTo: 10,
      emergencyFund: { target: 2e3, floor: 500, maxPerPayday: 500, account: "main", buffer: { amount: 0 } },
      accounts: [{ id: "main", name: "Checking", balance: 2e3, asOf: day, live: true, _owner: "m1" }],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: day
    },
    bills: [
      { id: "net", name: "Cableco Netlink", amount: 90, dueDays: [5], paidFrom: "main", autopay: true },
      { id: "phone", name: "Wavecell", amount: 60, dueDays: [12], paidFrom: "main", autopay: true },
      { id: "apps", name: "Orchard subscriptions", amount: 55, dueDays: [25], paidFrom: "main", autopay: true }
    ],
    debts: [],
    transactions: [
      { id: "n1", date: "2026-10-05", account: "main", description: "CABLECO-NETLINK", amount: -120, category: "Utilities" },
      { id: "v1", date: "2026-10-12", account: "main", description: "WAVECELL WIRELESS", amount: -160, category: "Utilities" },
      { id: "a1", date: "2026-09-23", account: "main", description: "Orchardside Grill", amount: -33.47, category: "Dining out" },
      ...["2026-08-14", "2026-09-14", "2026-10-14"].map((date, i) => ({ id: `s${i}`, date, account: "main", description: "CINEMAPLUS.COM", amount: -15.49, category: "Subscriptions" })),
      // A bank label, not a payee: never a bill.
      ...["2026-08-20", "2026-09-20", "2026-10-20"].map((date, i) => ({ id: `d${i}`, date, account: "main", description: "DDA DEBIT", amount: -40, category: "Fees" })),
      { id: "u1", date: "2026-11-02", account: "main", description: "MIDAS AUTO REPAIR", amount: -412.5, category: "Auto" },
      { id: "atm", date: "2026-11-02", account: "main", description: "ATM FEE", amount: -3, category: "Cash" },
      { id: "g1", date: "2026-11-02", account: "main", description: "Fuel Stop", amount: -45, category: "Gas stations" }
    ]
  };
  const r2 = withActualBills(withActualPay(base));
  const bill2 = (id) => r2.bills.find((b2) => b2.id === id);
  assert.equal(bill2("net").amount, 120, "a new price (here $90 to $120) is followed");
  assert.ok(cashEvents(r2, day, "2026-11-30").some((e) => e.id === "net" && e.amount === -120));
  assert.equal(bill2("phone").amount, 60, "a one-off charge far off the price isn’t taken for it");
  const twice = withActualBills(withActualPay({ ...base, profile: { ...base.profile, asOf: "2026-11-20" }, transactions: [...base.transactions, { id: "v2", date: "2026-11-12", account: "main", description: "WAVECELL WIRELESS", amount: -160, category: "Utilities" }] }));
  assert.equal(twice.bills.find((b2) => b2.id === "phone").amount, 160, "but the same new price twice is");
  assert.equal(bill2("apps").amount, 55, "Orchardside Grill isn’t an Orchard bill");
  const found = r2.bills.filter((b2) => b2.found);
  assert.deepEqual(found.map((b2) => [b2.name, b2.amount, b2.dueDays, b2.paidFrom, b2._owner]), [["CINEMAPLUS.COM", 15.49, [14], "main", "m1"]], "a charge that comes back every month is found as a bill (a bank label alone isn’t)");
  assert.ok(cashEvents(r2, day, "2026-11-30").some((e) => e.id === found[0].id && e.date === "2026-11-14" && e.amount === -15.49), "and planned like one");
  const notBill = withActualBills(withActualPay({ ...base, profile: { ...base.profile, notBills: [found[0].foundKey] } }));
  assert.ok(!notBill.bills.some((b2) => b2.found), "until someone says it isn’t a bill");
  const kept = withActualBills(withActualPay({ ...base, bills: [...base.bills, { id: "nf", name: "Cinemaplus", amount: 15.49, dueDays: [14], paidFrom: "main", autopay: true }] }));
  assert.ok(!kept.bills.some((b2) => b2.found) && kept.bills.find((b2) => b2.id === "nf").lastPaid, "once it’s a bill, it’s that bill");
  assert.ok(withActualBills(withActualPay({ ...base, profile: { ...base.profile, accounts: [{ ...base.profile.accounts[0], live: false }] } })).bills.every((b2) => !b2.found), "only from accounts the app sees");
  const u = unexpectedThisWeek(r2, day);
  assert.deepEqual([u.total, u.tx.map((t2) => t2.id)], [412.5, ["u1"]], "a one-off car repair is unexpected; the gas, the ATM fee and the bills aren’t");
  assert.ok(spendingWeek(r2, day).tx.some((t2) => t2.id === "atm"), "the ATM fee is spending money");
}
section("Money set aside on earlier paydays is remembered");
{
  const at = (asOf2) => withActualBills(withActualPay({
    today: asOf2,
    utilities: {},
    history: [],
    subscriptions: [],
    notes: [],
    cardTx: [],
    transactions: [],
    profile: {
      incomes: [{ id: "p", name: "Paycheck", amount: 1824.88, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-11-04", account: "main" }],
      weeklyEveryday: 500,
      everydayAccount: "main",
      everydayCategories: [],
      roundTo: 10,
      emergencyFund: { target: 2e3, floor: 1500, maxPerPayday: 500, account: "main", buffer: { amount: 200 } },
      accounts: [{ id: "main", name: "Checking", balance: 1947.16, asOf: asOf2 }],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: asOf2
    },
    bills: [
      { id: "anniv", name: "Anniversary", amount: 500, dueDays: [14], everyMonths: 12, nextDue: "2026-11-14", occasion: true, paidFrom: "main", category: "Occasions" },
      { id: "heloc", name: "Home equity line", amount: 1385.75, dueDays: [13], paidFrom: "main" }
    ],
    debts: []
  }));
  const p3 = paydayPlan(at("2026-11-03"), "2026-11-03", 2);
  assert.deepEqual(p3.paydays[0].setAsides.map((x) => [x.name, x.amount]), [["Anniversary", 500]]);
  const p6 = paydayPlan(at("2026-11-06"), "2026-11-06", 2);
  assert.deepEqual(p6.before.setAside.map((x) => [x.name, x.amount]), [["Anniversary", 500]], "what the last payday set aside is remembered");
  assert.equal(p6.before.cashAfter, Math.round((1947.16 - 500 - 500) * 100) / 100, "and kept out of the cushion (with this week’s $500 spending money)");
  const nov11 = p6.paydays[0];
  assert.ok(nov11.items.some((e) => e.id === "anniv" && e.fromSetAside) && !nov11.setAsides.length, "the bill is paid from it, not topped up");
  assert.equal(nov11.short, Math.round((1385.75 + 500 - 1824.88) * 100) / 100, "so the week is short only what the bills and spending money need beyond the paycheck");
  assert.equal(nov11.efHave, Math.round((1947.16 - 500 - 500 - (1385.75 + 500 - 1824.88) - 200) * 100) / 100, "and the emergency fund comes out the same either way");
  const withCard = (asOf2) => ({ ...at(asOf2), debts: [{ id: "buildmart", name: "Buildmart card", balance: 2721.82, apr: 0.2915, payment: 0, minimum: 0, dueDay: null, balanceAsOf: asOf2 }] });
  const [w11, w18, w25] = paydayPlan(withCard("2026-11-06"), "2026-11-06", 3).paydays;
  assert.ok(w11.short > 0 && w11.belowFloor && w11.wasBelow, "Nov 11: short, with the fund already under its floor (not put there by this week)");
  assert.equal(w18.ef, Math.round((1500 - w11.efHave) * 100) / 100, "Nov 18 fills it back to the floor, past the $500 cap");
  assert.equal(w18.efHave, Math.round((1500 + w18.leftover) * 100) / 100, "(plus what rounding the extra left over)");
  assert.ok(w18.wasBelow && w18.extras.length === 1 && w18.extras[0].amount === 510, "and only what’s left goes to the card");
  assert.ok(w25.ef <= 500 && w25.efHave === Math.round((2e3 + w25.leftover) * 100) / 100 && !w25.wasBelow, "then at most $500 a payday, up to the target");
  const skipOn = (day) => ({ ...withCard("2026-11-06"), checks: { [day]: { "skip-extras": { skip: true, on: "2026-11-06" } } } });
  const s18 = paydayPlan(skipOn("2026-11-18"), "2026-11-06", 3).paydays[1];
  assert.deepEqual([s18.skipped, s18.skippedToFund, s18.extras.map((x) => x.amount)], [true, 500, [10]], "Nov 18’s extra skipped: $500 fills the fund to $2,000, $10 still goes to the card");
  assert.equal(s18.ef, Math.round((w18.ef + 500) * 100) / 100);
  assert.equal(s18.efHave, Math.round((2e3 + s18.leftover) * 100) / 100);
  const s25 = paydayPlan(skipOn("2026-11-25"), "2026-11-06", 3).paydays[2];
  assert.ok(s25.skipped && s25.skippedToFund === 0 && s25.extras.length === w25.extras.length, "with the fund already full, the extra still goes to debt");
  assert.deepEqual(paydayPlan(withCard("2026-11-06"), "2026-11-06", 3).paydays.map((p2) => p2.skipped), [void 0, void 0, void 0], "nothing skipped unless asked");
  const above = paydayPlan({ ...withCard("2026-11-06"), profile: { ...withCard("2026-11-06").profile, accounts: [{ id: "main", name: "Checking", balance: 4200, asOf: "2026-11-06" }] } }, "2026-11-06", 2).paydays;
  assert.ok(above[0].efHave >= 1500 && !above[0].wasBelow && above[1].ef <= 500, "above the floor: the cap as before");
}
section("Paycheck timing: early, on payday, late");
{
  const at = (asOf2, tx, live = true, open = false) => (open ? (d) => d : settled)(withActualBills(withActualPay({
    today: asOf2,
    utilities: {},
    history: [],
    subscriptions: [],
    notes: [],
    cardTx: [],
    profile: {
      incomes: [{ id: "p", name: "Paycheck", amount: 1824.88, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-10-07", account: "main" }],
      weeklyEveryday: 500,
      everydayAccount: "main",
      everydayCategories: ["Gas stations"],
      roundTo: 10,
      emergencyFund: { target: 2e3, floor: 500, maxPerPayday: 500, account: "main", buffer: { amount: 0 } },
      accounts: [{ id: "main", name: "Checking", balance: 2e3, asOf: asOf2, live }],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: asOf2
    },
    bills: [],
    debts: [{ id: "card", name: "Card", balance: 3e3, balanceAsOf: asOf2, apr: 0.3, payment: 100, minimum: 100, dueDay: 20, autopay: true, paidFrom: "main" }],
    transactions: [{ id: "o1", date: "2026-10-28", account: "main", description: "PAYROLL", amount: 1824.88, category: "Income" }, ...tx]
  })));
  const early = { id: "n1", date: "2026-11-02", account: "main", description: "PAYROLL PAID EARLY", amount: 1824.88, category: "Income" };
  const gas = { id: "g", date: "2026-11-02", account: "main", description: "Gas", amount: -87.65, category: "Gas stations" };
  const pays = (d, today, to) => cashOutlook(d, today, to).filter((e) => e.kind === "pay");
  const mon = at("2026-11-02", [early, gas]);
  const w = spendingWeek(mon, "2026-11-02");
  assert.deepEqual(
    [w.start, w.end, w.allowance, w.left, w.cameIn],
    ["2026-11-02", "2026-11-10", 500, 412.35, "2026-11-02"],
    "an early paycheck starts its week the day it comes in, with the same $500 for the 9 days to the next payday, and Monday’s gas comes out of that week"
  );
  const pm = paydayPlan(mon, "2026-11-02", 2);
  assert.ok(pm.paydays[0].date === "2026-11-04" && pm.paydays[0].paidEarly && pm.paydays[0].weekStarted, "Wednesday’s payday is still planned, marked early");
  assert.equal(pm.before.cash, Math.round((2e3 - 1824.88 + 87.65) * 100) / 100, "the cash before it leaves out the paycheck (what its week spent came out of it)");
  const om = cashOutlook(mon, "2026-11-02", "2026-11-12");
  assert.ok(!om.some((e) => e.kind === "pay" && e.date === "2026-11-04") && !om.some((e) => e.kind === "spending" && e.date === "2026-11-04"), "the paycheck and its week’s spending money count once");
  assert.equal(om[0].amount, -412.35);
  const chartMon = cashPlanDaily(mon, "2026-11-02", "2026-11-12");
  for (const pt2 of chartMon.filter((x) => x.date > "2026-11-02")) assert.equal(om.filter((e) => e.date <= pt2.date).pop().balance, pt2.y, `early week: the running balance matches the cash plan on ${pt2.date}`);
  for (const [label, tx] of [["came Monday", [early]], ["came Wednesday", [{ ...early, date: "2026-11-04" }]]]) {
    const wed = at("2026-11-04", tx);
    assert.deepEqual(pays(wed, "2026-11-04", "2026-11-10"), [], `${label}: the paycheck isn’t added again on payday`);
    const pw = paydayPlan(wed, "2026-11-04", 2);
    assert.ok(pw.paydays[0].date === "2026-11-04" && pw.paydays[0].cameIn, `${label}: that payday’s plan stays up on payday`);
    assert.equal(pw.before.cash, Math.round((2e3 - 1824.88) * 100) / 100);
    assert.ok(cashOutlook(wed, "2026-11-04", "2026-11-10").some((e) => e.kind === "extra" && e.date === "2026-11-04"), `${label}: its extra payment is today`);
  }
  assert.equal(paydayPlan(at("2026-11-04", [{ ...early, date: "2026-11-04" }]), "2026-11-04", 1).paydays[0].paidEarly, false, "on time isn’t early");
  const thu = at("2026-11-05", []);
  assert.deepEqual(pays(thu, "2026-11-05", "2026-11-10").map((e) => [e.date, e.amount, e.lateIn]), [["2026-11-05", 1824.88, "2026-11-04"]], "a late paycheck is still expected");
  const pt = paydayPlan(thu, "2026-11-05", 2);
  assert.ok(pt.paydays[0].date === "2026-11-04" && pt.paydays[0].late && pt.paydays[0].on === "2026-11-06", "its payday stays in the plan; its money moves when it comes in");
  assert.ok(!pt.paydays[0].items.some((e) => e.date <= "2026-11-05"), "and it doesn’t pay what’s already gone out again");
  assert.equal(at("2026-11-09", []).profile.incomes[0].lateOn, void 0, "more than 3 days late isn’t expected anymore");
  const spentLast = { id: "l1", date: "2026-10-29", account: "main", description: "Gas", amount: -300, category: "Gas stations" };
  const roll = paydayPlan(at("2026-11-02", [early, gas, spentLast]), "2026-11-02", 2);
  assert.deepEqual([roll.before.unspent, roll.paydays[0].rolled], [200, 200], "last week spent $300 of its $500: the $200 left goes with Wednesday’s paycheck");
  assert.equal(roll.before.cashAfter, Math.round((2e3 - 1824.88 + 87.65 - 200) * 100) / 100, "and it isn’t cushion");
  const noRoll = paydayPlan(at("2026-11-02", [gas, spentLast]), "2026-11-02", 2);
  assert.deepEqual([noRoll.before.unspent, noRoll.paydays[0].rolled], [0, 0], "while that week is still on (the paycheck isn’t in), it’s still that week’s to spend");
  assert.equal(noRoll.before.spendLeft, 112.35, "(Monday’s gas is that week’s too)");
  {
    const pay = (id, date, amount) => ({ id, date, account: "main", description: "PAYROLL", amount, category: "Income" });
    const usual = [pay("a", "2026-11-03", 1820.47), pay("b", "2026-11-10", 1820.47), pay("c", "2026-11-17", 1820.47), pay("d", "2026-11-24", 1820.47)];
    const short = pay("e", "2026-12-01", 1100);
    const on = (asOf2, tx) => {
      const d = at(asOf2, []);
      const raw = { id: "p", name: "Paycheck", amount: 2300, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-10-07", account: "main" };
      return withActualBills(withActualPay({ ...d, profile: { ...d.profile, incomes: [raw] }, transactions: [...usual, ...tx] }));
    };
    const thu2 = on("2026-12-03", [short]);
    assert.deepEqual([thu2.profile.incomes[0].amount, thu2.profile.incomes[0].lateOn], [1820.47, void 0], "the plan follows $1,820, and Dec 2’s paycheck is in");
    assert.equal(spendingWeek(thu2, "2026-12-03").cameIn, "2026-12-01");
    assert.deepEqual(
      ["date", "wentBy", "pay", "late", "on"].map((k) => paydayPlan(thu2, "2026-12-03", 2).paydays[0][k]),
      ["2026-12-02", true, 1100, void 0, "2026-12-04"],
      "not done yet: its payday stays up, planned with what came in, its steps from tomorrow"
    );
    assert.ok(!paydayPlan(settled(thu2), "2026-12-03", 2).paydays.some((p2) => p2.date === "2026-12-02"), "its payday is over: nothing more is coming for it");
    assert.deepEqual(pays(thu2, "2026-12-03", "2026-12-10").map((e) => [e.date, e.amount]), [["2026-12-08", 1820.47]], "the next one is the next one");
    const tue = on("2026-12-01", [short]);
    const pt2 = paydayPlan(tue, "2026-12-01", 2);
    assert.deepEqual([pt2.paydays[0].date, pt2.paydays[0].pay, pt2.paydays[0].paidEarly], ["2026-12-02", 1100, true]);
    assert.equal(pt2.before.cash, Math.round((2e3 - 1100) * 100) / 100);
    const none = on("2026-12-03", []);
    assert.deepEqual(none.profile.incomes[0].lateOn, ["2026-12-02"]);
    assert.equal(paydayPlan(none, "2026-12-03", 2).paydays[0].pay, 1820.47);
    const full = fullPayData({ ...tue, profile: { ...tue.profile, incomes: [{ ...tue.profile.incomes[0], fullAmount: 2148.81 }] } }, "2026-12-01");
    assert.deepEqual(paydayPlan(full, "2026-12-01", 2).paydays.map((p2) => [p2.date, p2.pay]), [["2026-12-02", 1100], ["2026-12-09", 2148.81]]);
    assert.equal(spendingWeek(full, "2026-12-03").cameIn, spendingWeek(tue, "2026-12-03").cameIn);
    const fullThu = fullPayData({ ...thu2, profile: { ...thu2.profile, incomes: [{ ...thu2.profile.incomes[0], fullAmount: 2148.81 }] } }, "2026-12-03");
    assert.ok(!paydayPlan(settled(fullThu), "2026-12-03", 2).paydays.some((p2) => p2.date === "2026-12-02"));
    assert.equal(paydayPlan(fullThu, "2026-12-03", 2).paydays[0].pay, 1100, "(not done yet, it’s what came in on the full-pay plan too)");
    assert.deepEqual(on("2026-12-03", [pay("e", "2026-12-01", 900)]).profile.incomes[0].lateOn, ["2026-12-02"]);
  }
  const manual = at("2026-11-04", [], false);
  assert.equal(paydayPlan(manual, "2026-11-04", 1).paydays[0].date, "2026-11-11");
  assert.equal(spendingWeek(at("2026-11-02", [early], false), "2026-11-02").start, "2026-10-28");
  {
    const wed = paydayPlan(at("2026-11-04", [early]), "2026-11-04", 3);
    const thuOpen = at("2026-11-05", [early], true, true);
    const thu2 = paydayPlan(thuOpen, "2026-11-05", 3);
    const steps = (p2) => ({ transfers: p2.transfers.map((t2) => [t2.id, t2.total]), moves: p2.moves.map((m) => [m.id, m.total]), extras: p2.extras.map((x) => [x.id, x.amount]), ef: p2.ef, short: p2.short });
    assert.deepEqual(
      [thu2.paydays[0].date, thu2.paydays[0].wentBy, thu2.paydays[0].paidEarly, thu2.paydays[0].cameIn, thu2.paydays[0].on],
      ["2026-11-04", true, true, true, "2026-11-06"],
      "Wednesday’s payday is still the first, its steps from tomorrow"
    );
    assert.ok(thu2.paydays[0].extras.length > 0, "(it has an extra payment to make)");
    assert.deepEqual(steps(thu2.paydays[0]), steps(wed.paydays[0]), "with the same steps as on payday");
    assert.deepEqual(steps(thu2.paydays[1]), steps(wed.paydays[1]), "and the next payday is its own, not this one’s on top");
    assert.equal(thu2.before.cash, Math.round((2e3 - 1824.88) * 100) / 100, "its paycheck is in the cash: left out of the cash it’s planned from");
    assert.deepEqual(pays(thuOpen, "2026-11-05", "2026-11-12").map((e) => e.date), ["2026-11-11"], "and not expected again");
    const ot = cashOutlook(thuOpen, "2026-11-05", "2026-11-12");
    assert.deepEqual(ot.filter((e) => e.kind === "extra").map((e) => [e.date, -e.amount]).slice(0, 1), [["2026-11-06", thu2.paydays[0].extras[0].amount]], "its extra payment goes out tomorrow");
    const mark = (on, keys = stepKeys(thu2.paydays[0])) => ({ ...thuOpen, checks: { "2026-11-04": Object.fromEntries(keys.map((k) => [k, { amount: 1, on }])) } });
    assert.equal(paydayPlan(mark("2026-11-04"), "2026-11-05", 2).paydays[0].date, "2026-11-11", "done on payday: the plan starts from the next one");
    assert.equal(paydayPlan(mark("2026-11-05"), "2026-11-05", 2).paydays[0].date, "2026-11-04", "done today: it stays up today");
    assert.equal(paydayPlan(mark("2026-11-04", []), "2026-11-05", 2).paydays[0].date, "2026-11-04", "not all done: it stays up");
    assert.equal(paydayPlan(mark("2026-11-04"), "2026-11-05", 1).paydays[0].date, "2026-11-11");
    const cardWas = (steps2, keys) => ({ ...thuOpen, checks: { "2026-11-04": Object.fromEntries(keys.map((k) => [k, { amount: 1, on: "2026-11-04", at: "2026-11-04T15:00:00.000Z", steps: steps2 }])) } });
    assert.ok(stepKeys(thu2.paydays[0]).length && !stepKeys(thu2.paydays[0]).includes("xfer-old"));
    assert.equal(paydayPlan(cardWas(["xfer-old"], ["xfer-old"]), "2026-11-05", 2).paydays[0].date, "2026-11-11", "all the card asked was done: the next payday is first");
    assert.equal(paydayPlan(cardWas(["xfer-old", ...stepKeys(thu2.paydays[0])], ["xfer-old"]), "2026-11-05", 2).paydays[0].date, "2026-11-04", "not all of it: it stays up");
    assert.equal(paydayPlan(at("2026-11-10", [early], true, true), "2026-11-10", 1).paydays[0].date, "2026-11-04", "still up the day before the next payday");
    assert.equal(paydayPlan(at("2026-11-11", [early], true, true), "2026-11-11", 1).paydays[0].date, "2026-11-11", "gone on the next payday");
    assert.equal(paydayPlan(at("2026-11-05", [early], false, true), "2026-11-05", 1).paydays[0].date, "2026-11-11");
    const lateIn = at("2026-11-06", [{ ...early, id: "n2", date: "2026-11-06", amount: 1850 }], true, true);
    const fri = paydayPlan(lateIn, "2026-11-06", 2).paydays[0];
    assert.deepEqual([fri.date, fri.wentBy, fri.cameIn, fri.paidEarly, fri.late, fri.pay], ["2026-11-04", true, true, false, void 0, 1850], "a late paycheck that’s in: its payday is up, planned with what came in");
    assert.deepEqual(pays(lateIn, "2026-11-06", "2026-11-12").map((e) => e.date), ["2026-11-11"], "and it isn’t expected again");
  }
  {
    const water = { id: "water", name: "Water", lender: "Aqua", amount: 900, dueDays: [6], autopay: true, paidFrom: "main", category: "Utilities" };
    const withBill = (asOf2, tx) => withActualBills(withActualPay({
      ...at(asOf2, [], true, true),
      profile: { ...at(asOf2, [], true, true).profile, accounts: [{ id: "main", name: "Checking", balance: 3e3 - tx.reduce((s, t2) => s - (t2.amount < 0 ? t2.amount : 0), 0), asOf: asOf2, live: true }] },
      bills: [water],
      transactions: [{ id: "o1", date: "2026-10-28", account: "main", description: "PAYROLL", amount: 1824.88, category: "Income" }, early, ...tx]
    }));
    const paid = { id: "w1", date: "2026-11-06", account: "main", description: "AQUA WATER PAYMENT", amount: -900, category: "Utilities" };
    const onPayday = paydayPlan(withBill("2026-11-04", []), "2026-11-04", 2).paydays[0];
    const after = paydayPlan(withBill("2026-11-07", [paid]), "2026-11-07", 2);
    const p2 = after.paydays[0];
    assert.ok(onPayday.items.some((e) => e.id === "water" && e.amount === -900), "(on payday the water bill is one of its bills)");
    assert.deepEqual([p2.date, p2.wentBy], ["2026-11-04", true]);
    assert.deepEqual(p2.items.filter((e) => e.id === "water").map((e) => [e.date, e.amount, e.paid]), [["2026-11-06", -900, true]], "paid since: still its bill, listed as paid");
    assert.deepEqual([p2.billsTotal, p2.ef, p2.extras.map((x) => x.amount)], [onPayday.billsTotal, onPayday.ef, onPayday.extras.map((x) => x.amount)], "its plan is what it was on payday");
    assert.ok(onPayday.ef > 0 && onPayday.extras.length, "(it fills the emergency fund and makes an extra payment)");
  }
  {
    const side2 = { id: "s", name: "Side job", amount: 400, frequency: "weekly", weekday: "Tuesday", firstPayDate: "2026-10-06", account: "main" };
    const base = at("2026-11-05", [], true, true);
    const main = { id: "p", name: "Paycheck", amount: 1824.88, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-10-07", account: "main" };
    const two = withActualBills(withActualPay({
      ...base,
      profile: { ...base.profile, incomes: [main, side2] },
      transactions: [...base.transactions, { id: "o2", date: "2026-10-27", account: "main", description: "SIDE JOB", amount: 400, category: "Income" }, early]
    }));
    const open = paydayPlan(two, "2026-11-05", 3).paydays;
    assert.deepEqual(open.map((p2) => [p2.date, !!p2.wentBy, !!p2.late]), [["2026-11-03", false, true], ["2026-11-04", true, false], ["2026-11-10", false, false]]);
    const done = { ...two, checks: { "2026-11-04": Object.fromEntries(stepKeys(open[1]).map((k) => [k, { amount: 1, on: "2026-11-04" }])) } };
    assert.deepEqual(paydayPlan(done, "2026-11-05", 3).paydays.map((p2) => p2.date), ["2026-11-03", "2026-11-10", "2026-11-11"], "done: gone, the late one still up");
  }
}
section("Bills that change every month, and utilities");
{
  const at = (asOf2, bills, transactions, utilities = {}) => withActualBills({
    today: asOf2,
    utilities,
    history: [],
    cardTx: [],
    subscriptions: [],
    notes: [],
    profile: {
      incomes: [{ id: "p", name: "Paycheck", amount: 2e3, frequency: "weekly", weekday: "Friday", firstPayDate: "2026-10-02", account: "main" }],
      weeklyEveryday: 300,
      everydayAccount: "main",
      everydayCategories: [],
      roundTo: 1,
      emergencyFund: { target: 1e3, floor: 500, maxPerPayday: 200, account: "main", buffer: { amount: 0 } },
      accounts: [{ id: "main", name: "Main", balance: 3e3, asOf: asOf2, live: true }],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: asOf2
    },
    bills,
    debts: [],
    transactions
  });
  const pay = (date, description, amount) => ({ id: `${date}-${description}`, date, account: "main", description, amount: -amount, category: "Utilities" });
  const water = { id: "water", name: "WA Lakeside Water", amount: 80, dueDays: [9], paidFrom: "main" };
  const waterPays = [pay("2026-09-09", "WA LAKESIDE WATER", 78.2), pay("2026-10-09", "WA LAKESIDE WATER", 76.12), pay("2026-11-09", "WA LAKESIDE WATER", 95.1)];
  const w = at("2026-11-10", [water], waterPays).bills[0];
  assert.deepEqual([w.amount, w.averaged], [83.14, 3], "a bill that’s different every time is planned at the average of its last 3");
  const streamco = { id: "streamco", name: "StreamCo", amount: 15.49, dueDays: [9], paidFrom: "main" };
  const h = at("2026-11-10", [streamco], [pay("2026-09-09", "STREAMCO", 15.49), pay("2026-10-09", "STREAMCO", 15.49), pay("2026-11-09", "STREAMCO", 17.99)]).bills[0];
  assert.deepEqual([h.amount, h.averaged], [17.99, void 0], "one with a set price follows the last charge (a new price included)");
  const elec = { id: "elec", name: "Ridge Power electric", amount: 250, dueDays: [16], paidFrom: "main", utility: "elec" };
  const table = { elec: { name: "Electric", payMonthOffset: 1, months: { "2026-08": { amount: 200 }, "2026-09": { amount: 250 }, "2026-10": { amount: 220 }, "2026-11": { amount: 300 }, "2026-12": { amount: 400 } } } };
  const elecPays = [pay("2026-09-15", "RIDGE POWER", 180), pay("2026-10-15", "RIDGE POWER", 225), pay("2026-11-16", "RIDGE POWER", 198)];
  const e = at("2026-11-17", [elec], elecPays, table);
  assert.equal(e.utilities.elec.level, 0.9);
  assert.deepEqual(e.utilities.elec.months["2026-11"], { amount: 270, estimate: 300 });
  assert.deepEqual(e.utilities.elec.months["2026-10"], { amount: 198, actual: true, estimate: 220 });
  assert.equal(e.bills[0].amount, 225, "and the monthly average the budget uses");
  const ev = (d, from, to) => cashEvents(d, from, to).filter((x) => x.id === "elec").map((x) => [x.date, x.amount, x.estimated]);
  assert.deepEqual(ev(e, "2026-12-01", "2027-01-31"), [["2026-12-16", -270, true], ["2027-01-16", -360, true]]);
  assert.deepEqual(ev(e, "2027-09-01", "2027-09-30"), [["2027-09-16", -162, true]], "past the table: last August’s real $180 at 90%");
  const one = at("2026-10-02", [elec], elecPays.slice(0, 1), table);
  assert.equal(one.utilities.elec.level, 0.967, "one real bill (90%) moves it a third of the way");
  const far = at("2026-11-17", [elec], elecPays.map((x) => ({ ...x, amount: x.amount * 3 })), table);
  assert.equal(far.utilities.elec.level, 1.5, "and never past 150%");
  assert.deepEqual(at("2026-11-17", [elec], [], table).utilities.elec, table.elec, "no real bills yet: the estimates as they are");
  const kept = cleanRecord("utility", { months: { "2026-11": { amount: 64.59, actual: true }, "2026-12": { amount: 188.98 } } }, { name: "Gas", months: { "2026-11": { amount: 99.81 }, "2026-12": { amount: 188.98 } } });
  assert.deepEqual(kept.months["2026-11"], { usage: null, amount: 64.59, actual: true, estimate: 99.81 });
  assert.deepEqual(kept.months["2026-12"], { usage: null, amount: 188.98, actual: false });
  const dec = at("2026-12-07", [elec, streamco], elecPays, table);
  assert.deepEqual(
    toUpdate(dec, "2026-12-07"),
    [{ kind: "bill", id: "elec", name: "Ridge Power electric", due: "2026-12-16", amount: 270, utility: "elec", remind: ["2026-12-06", "2026-12-10"] }],
    "a bill with a set price (StreamCo) isn’t asked for"
  );
  assert.deepEqual(toUpdate(dec, "2026-12-05"), [], "nor one more than 10 days out");
  const decIn = { ...dec, utilities: { elec: { ...dec.utilities.elec, months: { ...dec.utilities.elec.months, "2026-11": { amount: 301.4, actual: true } } } } };
  assert.deepEqual(toUpdate(decIn, "2026-12-07"), [], "once the real bill is in, nothing to ask");
  const wd = at("2026-12-01", [water], waterPays);
  assert.deepEqual(toUpdate(wd, "2026-12-01").map((x) => [x.id, x.due, x.amount]), [["water", "2026-12-09", 83.14]]);
  const entered = { ...wd, bills: wd.bills.map((b2) => ({ ...b2, billAmount: 92.4, billFor: "2026-12-09" })) };
  assert.deepEqual(toUpdate(entered, "2026-12-01"), []);
  assert.deepEqual(
    cashEvents(entered, "2026-12-01", "2027-01-31").filter((x) => x.id === "water").map((x) => [x.date, x.amount, x.estimated]),
    [["2026-12-09", -92.4, false], ["2027-01-09", -83.14, true]],
    "the entered bill is used for its date only"
  );
  const cardAt = (today, extra = {}) => toUpdate({ ...wd, bills: [], debts: [{ id: "buildmart", name: "Buildmart card", type: "card", balance: 2721.82, balanceAsOf: "2026-11-06", dueDay: 2, statementDay: 9, ...extra }] }, today);
  assert.deepEqual(cardAt("2026-11-10"), [], "its statement (Nov 9) isn’t out yet");
  assert.deepEqual(cardAt("2026-11-11"), [{ kind: "debt", id: "buildmart", name: "Buildmart card", due: "2026-12-02", balanceAsOf: "2026-11-06", remind: ["2026-11-11", "2026-11-26"] }]);
  assert.deepEqual(cardAt("2026-11-11", { balanceAsOf: "2026-11-09" }), [], "the statement’s own balance is up to date");
  assert.deepEqual(cardAt("2026-11-11", { link: "acc-1" }), [], "a linked card updates itself");
  assert.deepEqual(cardAt("2026-11-11", { type: "loan" }), [], "a loan’s payment doesn’t change");
  assert.deepEqual(cardAt("2026-11-09", { statementDay: null, balanceAsOf: "2026-10-01" }), [], "no statement day: about 24 days before it’s due (Nov 8), out 2 days later");
  assert.equal(cardAt("2026-11-10", { statementDay: null, balanceAsOf: "2026-10-01" })[0].remind[0], "2026-11-10");
  const orchard = (today, asOf2) => cardAt(today, { id: "orchard", name: "Orchard Card", dueDay: "last", statementDay: "last", balanceAsOf: asOf2 });
  assert.deepEqual(orchard("2026-11-10", "2026-11-02"), [], "Orchard Card: the Oct 31 statement (due Nov 30) is already in");
  assert.equal(orchard("2026-12-02", "2026-11-02")[0].due, "2026-12-31", "and on Dec 2 the Nov 30 one is asked for");
  const items = toUpdate(dec, "2026-12-07");
  let r1 = updateReminder(items, {}, "2026-12-07");
  assert.deepEqual(r1.message, { title: "Update before it’s due", body: "Ridge Power electric, due Wed, Dec 16: planned at about $270. Enter the real bill.", url: "/#todo", tag: "prep" });
  assert.equal(updateReminder(items, r1.sent, "2026-12-08").message, null, "once a day isn’t nagging: only on its days");
  const r2 = updateReminder(items, r1.sent, "2026-12-10");
  assert.ok(r2.message, "the day before the payday that pays it, again");
  assert.equal(updateReminder(items, r2.sent, "2026-12-11").message, null, "and that’s all");
  assert.deepEqual(updateReminder(items, {}, "2026-12-12").sent, { "bill:elec:2026-12-16": 2 }, "a missed day sends one, not two");
  assert.deepEqual(updateReminder([], r2.sent, "2026-12-12").sent, {}, "done ones are forgotten");
  const five = ["a", "b", "c", "d", "e"].map((id) => ({ kind: "debt", id, name: id, due: "2026-12-25", balanceAsOf: "2026-11-01", remind: ["2026-12-01"] }));
  const m5 = updateReminder(five, {}, "2026-12-01").message;
  assert.deepEqual([m5.title, m5.body.split("\n").length, m5.body.split("\n")[4]], ["5 to update before they’re due", 5, "+1 more"]);
  assert.equal(m5.body.split("\n")[0], "a, due Fri, Dec 25: the new statement should be out. Update the balance and minimum.");
  if (seed) {
    const wdb = sqlite(new DatabaseSync(":memory:"));
    await ensureSchema(wdb);
    const old = { ...seed, debts: seed.debts.map((d) => d.id === "store-card" ? { ...d, balanceAsOf: "2026-10-09" } : d) };
    await importOnce(wdb, { seed: old, today: TODAY });
    await upgradeData(wdb);
    const wctx = { db: wdb, kv: sqlKv(wdb), env: {}, today: () => TODAY, defer: () => {
    } };
    await wctx.kv.put("sub:w", JSON.stringify(device));
    const sent = [];
    const fetchWas = globalThis.fetch;
    globalThis.fetch = async (url) => {
      sent.push(String(url));
      return new Response("", { status: 201 });
    };
    const tick = (utc, day = TODAY) => runScheduled(wctx, new Date(`${day}T${utc}:00Z`));
    await tick("07:00");
    assert.equal(sent.length, 0, "not at night");
    await tick("12:15");
    assert.equal(sent.length, 1, "in the morning: the store card’s statement to update");
    await tick("12:30");
    await tick("16:00");
    assert.equal(sent.length, 1, "once");
    await wctx.kv.put("schedule", JSON.stringify({ ...DEFAULT_SCHEDULE, topics: { ...DEFAULT_SCHEDULE.topics, prep: false } }));
    await tick("12:15", "2026-11-04");
    assert.equal(sent.length, 1, "turned off, nothing is sent");
    await wctx.kv.put("schedule", JSON.stringify(DEFAULT_SCHEDULE));
    await tick("13:15", "2026-11-05");
    assert.equal(sent.length, 2, "on again: the second reminder, before the payday that pays it");
    globalThis.fetch = fetchWas;
  }
}
section("When the paycheck usually comes in");
{
  const dep = (date) => ({ id: `pay-${date}`, date, account: "main", description: "PAYROLL PAID EARLY", amount: 1986.85, category: "Income" });
  const at = (asOf2, deposits) => settled(withActualBills(withActualPay({
    today: asOf2,
    utilities: {},
    history: [],
    subscriptions: [],
    notes: [],
    cardTx: [],
    profile: {
      incomes: [{ id: "p", name: "Paycheck", amount: 1986.85, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-10-07", account: "main" }],
      weeklyEveryday: 500,
      everydayAccount: "main",
      everydayCategories: ["Dining out"],
      roundTo: 10,
      emergencyFund: { target: 2e3, floor: 1500, maxPerPayday: 500, account: "main", buffer: { amount: 0 } },
      accounts: [{ id: "main", name: "Checking", balance: 3e3, asOf: asOf2, live: true }],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: asOf2
    },
    bills: [],
    debts: [{ id: "card", name: "Card", balance: 3e3, balanceAsOf: asOf2, apr: 0.3, payment: 100, minimum: 100, dueDay: 25, autopay: true, paidFrom: "main" }],
    transactions: deposits.map(dep)
  })));
  const d = at("2026-11-12", ["2026-10-26", "2026-11-02", "2026-11-09"]);
  assert.equal(d.profile.incomes[0].leadDays, 2, "paychecks that come in 2 days early are expected 2 days early");
  assert.deepEqual(paychecks(d.profile, "2026-11-12", "2026-11-20").map((c) => [c.date, c.expectedOn]), [["2026-11-18", "2026-11-16"]]);
  const o3 = cashOutlook(d, "2026-11-12", "2026-11-25");
  assert.deepEqual(o3.filter((e) => e.kind === "pay").map((e) => [e.date, e.payday]), [["2026-11-16", "2026-11-18"], ["2026-11-23", "2026-11-25"]], "the running balance has it the day it’s expected");
  assert.ok(o3.some((e) => e.kind === "spending" && e.date === "2026-11-16"), "and its week of spending money starts then");
  const pp = paydayPlan(d, "2026-11-12", 2);
  assert.deepEqual([pp.paydays[0].date, pp.paydays[0].expectedOn, pp.paydays[0].on], ["2026-11-18", "2026-11-16", "2026-11-16"], "the payday stays Wednesday (its bills too), its money moves Monday");
  const sw = spendingWeek(d, "2026-11-12");
  assert.deepEqual([sw.start, sw.end, sw.nextOn, sw.daysLeft], ["2026-11-09", "2026-11-17", "2026-11-16", 4], "this week’s money lasts until Monday, not Wednesday");
  assert.equal(spendingWeek(d, "2026-11-16").nextOn, void 0, "on Monday, until it comes in, the week runs on to its payday");
  assert.equal(spendingWeek(d, "2026-11-16").daysLeft, 2);
  assert.equal(at("2026-11-12", ["2026-10-28", "2026-11-02", "2026-11-09"]).profile.incomes[0].leadDays, 2, "one on time among 3: still 2 days early");
  assert.equal(at("2026-11-12", ["2026-10-28", "2026-11-04", "2026-11-09"]).profile.incomes[0].leadDays, void 0, "two on time: on payday");
  assert.equal(at("2026-11-12", ["2026-11-04", "2026-11-09"]).profile.incomes[0].leadDays, void 0, "of 2, the later one");
  const charge = (id, date, amount, category = "Dining out") => ({ id, date, account: "main", description: id, amount, category });
  const weekend = [
    charge("Speers Steakhouse", "2026-11-16", -347.75),
    charge("Shopnow", "2026-11-16", -216.4),
    charge("Roadway Fuel", "2026-11-16", -82.64),
    charge("Sub Shack", "2026-11-16", -13.85),
    charge("Taco Bell", "2026-11-16", -16.46),
    charge("Burger Barn", "2026-11-16", -16.06),
    charge("Shopnow ", "2026-11-16", -9.53),
    charge("Nayax", "2026-11-16", -2.9),
    charge("Turnpike", "2026-11-17", -55)
  ];
  const nov17 = (paid) => {
    const x = at("2026-11-17", paid);
    return withActualPay({ ...x, transactions: [...x.transactions, ...weekend] });
  };
  const right = nov17(["2026-11-03", "2026-11-10", "2026-11-17"]);
  assert.equal(right.profile.incomes[0].leadDays, 1, "paychecks that show up Tuesday are expected Tuesday");
  const wk = spendingWeek(right, "2026-11-17");
  assert.deepEqual([wk.start, wk.spent, wk.left, wk.nextOn, wk.daysLeft], ["2026-11-17", 55, 445, "2026-11-24", 7], "this week’s $500 starts fresh the day the paycheck showed up");
  const asBankDated = spendingWeek(nov17(["2026-11-02", "2026-11-09", "2026-11-16"]), "2026-11-17");
  assert.deepEqual([asBankDated.start, asBankDated.spent], ["2026-11-16", 760.59], "(by the bank’s dates the weekend’s charges landed in the new week: what the bank shows)");
  const acc = { name: "Checking 1111" };
  applyPlaid("account", acc, { type: "depository", current: 1863.71, available: 1675.43 }, null, "2026-11-24");
  assert.deepEqual([acc.balance, acc.held], [1675.43, 188.28], "a linked account keeps what the bank is holding");
  applyPlaid("account", acc, { type: "depository", current: 3531.49, available: 3531.49 }, null, "2026-11-25");
  assert.equal(acc.held, void 0, "and lets it go once nothing is");
  const nov24 = at("2026-11-24", ["2026-11-03", "2026-11-10", "2026-11-17"]);
  nov24.transactions.push(charge("GoFuel", "2026-11-19", -85.2), { ...charge("DDA DEBIT", "2026-11-23", -48.74), pending: true });
  const before = spendingWeek(nov24, "2026-11-24").spent;
  nov24.profile.accounts[0].held = 188.28;
  const wk24 = spendingWeek(nov24, "2026-11-24");
  assert.deepEqual([wk24.start, wk24.held, wk24.spent], ["2026-11-17", 139.54, Math.round((before + 139.54) * 100) / 100], "what the bank holds but hasn’t listed counts as this week’s spending");
  assert.equal(spendingWeek(nov24, "2026-11-16").held, void 0, "(not a week that’s over)");
  nov24.profile.accounts[0].live = false;
  assert.equal(spendingWeek(nov24, "2026-11-24").held, void 0, "(nor an account that isn’t linked)");
}
section("The day a bank transaction happened");
{
  const t2 = (date, amount) => ({ id: "x", date, amount });
  const seen2 = { day: "2026-11-17", before: "2026-11-16" };
  assert.equal(dayItHappened(t2("2026-11-16", 1816.05), null, null, seen2), "2026-11-17", "a deposit the bank dated the day before it showed up: the day it showed up");
  assert.equal(dayItHappened(t2("2026-11-16", 1816.05), null, null, { day: "2026-11-17", before: "2026-11-15" }), "2026-11-16", "not when Plaid hadn’t checked the bank that day (it could have been there all day)");
  assert.equal(dayItHappened(t2("2026-11-16", 1816.05), null, null, { day: "2026-11-17", before: null }), "2026-11-16", "nor on a login’s first pull");
  assert.equal(dayItHappened(t2("2026-11-15", 1816.05), null, null, seen2), "2026-11-16", "Plaid bringing it days late: still the morning after its bank date");
  assert.equal(dayItHappened(t2("2026-11-17", 1816.05), null, null, seen2), "2026-11-17", "one seen on its bank date stays there");
  assert.equal(dayItHappened(t2("2026-11-16", -347.75), null, null, seen2), "2026-11-16", "a charge is never moved later");
  assert.equal(dayItHappened(t2("2026-11-16", -347.75), null, { date: "2026-11-14" }, seen2), "2026-11-14", "a charge that posts keeps the day of its pending charge");
  assert.equal(dayItHappened(t2("2026-11-16", -347.75), null, { date: "2026-11-01" }, seen2), "2026-11-16", "(within a week)");
  assert.equal(dayItHappened(t2("2026-11-16", 1816.05), { date: "2026-11-17", raw: '{"bankDate":"2026-11-16"}' }, null, seen2), "2026-11-17", "a day set this way stays when the bank changes the transaction");
  assert.equal(dayItHappened(t2("2026-11-18", -20), { date: "2026-11-17", raw: "{}" }, null, seen2), "2026-11-18", "one the bank dated itself follows the bank");
  const ddb = sqlite(new DatabaseSync(":memory:"));
  await ensureSchema(ddb);
  await putDoc(ddb, "account", "main", { name: "Checking 1111", balance: 0, link: "acc-1111" });
  let now = "2026-11-14";
  let feed = {};
  const dctx = { db: ddb, kv: sqlKv(ddb), env: { PLAID_CLIENT_ID: "id", PLAID_SECRET: "secret" }, today: () => now, defer: () => {
  } };
  await dctx.kv.put("plaid:items", JSON.stringify([{ item_id: "item-1", institution: "Example Bank", access_token: "tok", cursor: "c0", bankAt: "2026-11-14T13:00:00Z" }]));
  const fetchWas = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname;
    const j = (x) => new Response(JSON.stringify(x));
    if (path === "/accounts/get") return j({ accounts: [{ account_id: "acc-1111", name: "Checking", mask: "1111", type: "depository", balances: { current: 2407.16, available: 2407.16 } }] });
    if (path === "/item/get") return j({ status: { transactions: { last_successful_update: feed.at } } });
    if (path === "/transactions/sync") return j({ added: feed.added || [], modified: feed.modified || [], removed: feed.removed || [], next_cursor: `c${++n}`, has_more: false });
    return new Response("{}", { status: 404 });
  };
  const ptx = (id, date, amount, extra = {}) => ({ transaction_id: id, account_id: "acc-1111", date, amount, name: id, pending: false, personal_finance_category: { primary: amount < 0 ? "INCOME" : "FOOD_AND_DRINK" }, ...extra });
  const stored = async (id) => ddb.first("SELECT date, raw FROM tx WHERE id = ?", [id]);
  try {
    feed = { at: "2026-11-14T23:30:00Z", added: [
      ptx("dinner-p", "2026-11-14", 347.75, { pending: true }),
      ptx("burger-p", "2026-11-14", 16.06, { pending: true, name: "DDA DEBIT", personal_finance_category: { primary: "GENERAL_MERCHANDISE" } }),
      ptx("refund-p", "2026-11-14", -29.47, { pending: true, name: "DDA CREDIT", personal_finance_category: { primary: "TRANSFER_IN" } })
    ] };
    await syncAll(dctx);
    now = "2026-11-16";
    feed = { at: "2026-11-16T22:00:00Z" };
    await syncAll(dctx);
    now = "2026-11-17";
    feed = { at: "2026-11-17T12:00:00Z", removed: [{ transaction_id: "dinner-p" }, { transaction_id: "burger-p" }, { transaction_id: "refund-p" }], added: [
      ptx("dinner", "2026-11-16", 347.75, { pending_transaction_id: "dinner-p" }),
      ptx("burger", "2026-11-16", 16.06, { pending_transaction_id: "burger-p", name: "Burger Barn", personal_finance_category: { primary: "FOOD_AND_DRINK" } }),
      ptx("refund", "2026-11-16", -29.47, { pending_transaction_id: "refund-p", name: "Shopnow", personal_finance_category: { primary: "GENERAL_MERCHANDISE" } }),
      ptx("payroll", "2026-11-16", -1816.05, { name: "EXAMPLE EMPLOYER PAYROLL PAID EARLY" }),
      ptx("turnpike", "2026-11-17", 55, { pending: true }),
      ptx("move-in", "2026-11-16", -400, { name: "FROM CHECKING 9876542222", personal_finance_category: { primary: "TRANSFER_IN" } })
    ] };
    await syncAll(dctx);
    assert.equal((await stored("p-payroll")).date, "2026-11-17", "the paycheck is dated the day it showed up");
    assert.equal((await getTx(ddb, "p-payroll")).bankDate, "2026-11-16", "and keeps the bank’s date beside it");
    assert.equal((await stored("p-dinner")).date, "2026-11-14", "the dinner is dated the day it was had, not the day it posted");
    assert.equal((await getTx(ddb, "p-dinner")).bankDate, "2026-11-16");
    assert.ok(!await stored("p-dinner-p"), "(the pending one is gone)");
    const catOf = async (id) => (await ddb.first("SELECT category FROM tx WHERE id = ?", [id])).category;
    assert.deepEqual(
      [await catOf("p-burger"), await catOf("p-refund")],
      ["Dining out", "Shopping"],
      'a posted charge is filed by its own merchant, not by the bank’s vague text on its pending one ("DDA DEBIT" Shopping, "DDA CREDIT" a transfer)'
    );
    assert.deepEqual([(await stored("p-turnpike")).date, (await getTx(ddb, "p-turnpike")).bankDate], ["2026-11-17", void 0], "one that happened on its date stays there");
    assert.equal((await stored("p-move-in")).date, "2026-11-16", "money moved between your own accounts keeps the bank’s date (like its other side)");
    assert.equal((await ddb.first("SELECT description FROM tx WHERE id = 'p-move-in'")).description, "FROM CHECKING ••2222", "a full account number in the bank’s text is cut to its last 4 digits as it comes in");
    assert.ok(!JSON.stringify(await dctx.kv.get("plaid:live", "json")).match(/\d{6,}/), "(and none is kept with the linked accounts)");
    feed = { at: "2026-11-17T15:00:00Z", modified: [ptx("payroll", "2026-11-16", -1816.05, { name: "PAYROLL" }), ptx("dinner", "2026-11-16", 357.75)] };
    await syncAll(dctx);
    assert.deepEqual([(await stored("p-payroll")).date, (await stored("p-dinner")).date], ["2026-11-17", "2026-11-14"], "the bank changing them later doesn’t move them back");
    await dctx.kv.put("plaid:items", JSON.stringify([{ item_id: "item-2", institution: "Example Bank", access_token: "tok2", cursor: null }]));
    feed = { at: "2026-11-17T16:00:00Z", added: [ptx("payroll-2", "2026-11-16", -500)] };
    await syncAll(dctx);
    assert.equal((await stored("p-payroll-2")).date, "2026-11-16", "a new login’s first pull keeps the bank’s dates");
  } finally {
    globalThis.fetch = fetchWas;
  }
  {
    const cdb = sqlite(new DatabaseSync(":memory:"));
    await ensureSchema(cdb);
    await putDoc(cdb, "settings", "household", { categoryRules: { "from checking": "Transfer" } });
    const raw = (category) => JSON.stringify({ category, detailed: "" });
    await cdb.batch([upsertTxSql([
      { id: "i-shopnow", account: "main", date: "2026-10-08", description: "Shopnow", amount: -24.63, category: "Shopping", source: "import" },
      { id: "p-burger", account: "main", date: "2026-11-16", description: "Burger Barn", amount: -16.06, category: "Shopping", source: "plaid", raw: raw("FOOD_AND_DRINK") },
      { id: "p-refund", account: "main", date: "2026-11-20", description: "Shopnow", amount: 29.47, category: "Transfer", source: "plaid", raw: raw("TRANSFER_IN") },
      { id: "p-move", account: "main", date: "2026-11-16", description: "FROM CHECKING ••2222", amount: 400, category: "Transfer", source: "plaid", raw: raw("TRANSFER_IN") },
      { id: "p-sent", account: "main", date: "2026-11-12", description: "PAY APP SENT ANYTOWN 7788", amount: -362.15, category: "Transfer", source: "plaid", raw: raw("TRANSFER_OUT") },
      { id: "p-hand", account: "main", date: "2026-11-16", description: "Taco Bell", amount: -9, category: "Shopping", source: "plaid", edited: 1, raw: raw("FOOD_AND_DRINK") },
      { id: "p-pend", account: "main", date: "2026-11-23", description: "DDA DEBIT", amount: -48.74, category: "Shopping", source: "plaid", pending: true, raw: raw("GENERAL_MERCHANDISE") },
      { id: "p-shop", account: "main", date: "2026-11-16", description: "Shopnow", amount: -216.4, category: "Shopping", source: "plaid", raw: raw("GENERAL_MERCHANDISE") },
      { id: "p-acct", account: "main", date: "2026-11-16", description: "TO CHECKING 1234567890", amount: -50, category: "Transfer", source: "plaid", raw: raw("TRANSFER_OUT") },
      { id: "p-short", account: "main", date: "2026-11-16", description: "Check #4521 WA 98001 card 7788", amount: -29, category: "Other", source: "plaid", raw: raw("") }
    ])]);
    await cdb.run("INSERT INTO kv (k, v) VALUES ('plaid:live', ?)", [JSON.stringify({ accounts: [{ account_id: "a", name: "CHECKING 1234567890", mask: "7890" }] })]);
    await upgradeData(cdb);
    assert.deepEqual(
      [(await getTx(cdb, "p-acct")).description, (await getTx(cdb, "p-short")).description],
      ["TO CHECKING ••7890", "Check #4521 WA 98001 card 7788"],
      "full account numbers already stored are cut to their last 4 digits; a check number, a ZIP code and a card’s last 4 stay"
    );
    assert.equal((await cdb.first("SELECT description FROM tx WHERE id = 'p-acct'")).description, "TO CHECKING ••7890", "(in the database itself, not only on the way out)");
    assert.equal(JSON.parse((await cdb.first("SELECT v FROM kv WHERE k = 'plaid:live'")).v).accounts[0].name, "CHECKING ••7890", "(and in the linked accounts’ names)");
    await cdb.batch([upsertTxSql([{ id: "m-typed", account: "main", date: "2026-11-17", description: "Paid 1234567890", amount: -5, category: "Other" }])]);
    assert.equal((await getTx(cdb, "m-typed")).description, "Paid ••7890", "and never shown in full, however it got in");
    const cats = Object.fromEntries((await cdb.all("SELECT id, category FROM tx")).map((r2) => [r2.id, r2.category]));
    assert.deepEqual(
      cats,
      { "i-shopnow": "Shopping", "p-burger": "Dining out", "p-refund": "Shopping", "p-move": "Transfer", "p-sent": "Transfer", "p-hand": "Shopping", "p-pend": "Shopping", "p-shop": "Shopping", "p-acct": "Transfer", "p-short": "Other", "m-typed": "Other" },
      "posted charges filed by their pending one’s vague text are filed again (a Shopnow refund counts back); real transfers, hand-filed and pending ones stay"
    );
    await cdb.run("UPDATE tx SET category = 'Shopping' WHERE id = 'p-burger'");
    await upgradeData(cdb);
    assert.equal((await cdb.first("SELECT category FROM tx WHERE id = 'p-burger'")).category, "Shopping", "only once");
  }
  const bdb = sqlite(new DatabaseSync(":memory:"));
  await ensureSchema(bdb);
  const realToday = localDay(new Date());
  const noonOf = (d) => `${d}T17:00:00.000Z`;
  await bdb.batch([upsertTxSql([
    { id: "p-pay", account: "main", date: addDays(realToday, -1), description: "PAYROLL", amount: 1816.05, category: "Income", source: "plaid", updated: noonOf(realToday) },
    { id: "p-same", account: "main", date: realToday, description: "REFUND", amount: 12, category: "Shopping", source: "plaid", updated: noonOf(realToday) },
    { id: "p-buy", account: "main", date: addDays(realToday, -1), description: "STEAKHOUSE", amount: -347.75, category: "Dining out", source: "plaid", updated: noonOf(realToday) },
    { id: "p-hand", account: "main", date: addDays(realToday, -1), description: "PAYROLL", amount: 100, category: "Income", source: "plaid", edited: 1, updated: noonOf(realToday) },
    { id: "p-move", account: "main", date: addDays(realToday, -1), description: "FROM CHECKING 2222", amount: 400, category: "Transfer", source: "plaid", updated: noonOf(realToday) },
    { id: "m-pay", account: "main", date: addDays(realToday, -1), description: "Cash", amount: 50, category: "Income", updated: noonOf(realToday) }
  ])]);
  await upgradeData(bdb);
  const dates = Object.fromEntries((await bdb.all("SELECT id, date FROM tx")).map((r2) => [r2.id, r2.date]));
  assert.deepEqual(
    dates,
    { "p-pay": realToday, "p-same": realToday, "p-buy": addDays(realToday, -1), "p-hand": addDays(realToday, -1), "p-move": addDays(realToday, -1), "m-pay": addDays(realToday, -1) },
    "a deposit already stored gets the day it showed up; charges, transfers, hand-edited and hand-entered ones stay"
  );
  assert.equal((await getTx(bdb, "p-pay")).bankDate, addDays(realToday, -1));
  await bdb.run("UPDATE tx SET date = ? WHERE id = ?", [addDays(realToday, -1), "p-pay"]);
  await upgradeData(bdb);
  assert.equal((await bdb.first("SELECT date FROM tx WHERE id = 'p-pay'")).date, addDays(realToday, -1), "only once");
}
section("Transfers between your own accounts, bill payments filed as purchases, a bill that moved its day");
{
  const day = "2026-11-11";
  const tx = (id, date, account, description, amount, category) => ({ id, date, account, description, amount, category, pending: false, edited: false, source: "plaid", note: "" });
  const at = (transactions, bills = []) => withActualBills(withActualPay(withOwnTransfers({
    today: day,
    utilities: {},
    history: [],
    subscriptions: [],
    notes: [],
    cardTx: [],
    profile: {
      incomes: [{ id: "p", name: "Paycheck", amount: 1824.88, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-10-07", account: "main" }],
      weeklyEveryday: 500,
      everydayAccount: "main",
      everydayCategories: ["Shopping", "Dining out", "Gas stations"],
      roundTo: 10,
      emergencyFund: { target: 2e3, floor: 1500, maxPerPayday: 500, account: "bills", buffer: { amount: 0 } },
      accounts: [{ id: "main", name: "Checking 1111", balance: 1725.2, asOf: day, live: true }, { id: "bills", name: "Checking 2222", balance: 1727.44, asOf: day, live: true }],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: day
    },
    bills,
    debts: [],
    transactions: [tx("pay", "2026-11-09", "main", "PAYROLL PAID EARLY", 1824.88, "Income"), tx("lunch", "2026-11-10", "main", "DDA DEBIT", -16.06, "Shopping"), ...transactions]
  })));
  const moved = at([tx("out", "2026-11-10", "main", "DDA DEBIT", -1070, "Shopping"), tx("in", "2026-11-10", "bills", "DDA CREDIT", 1070, "Transfer")]);
  assert.deepEqual(
    moved.transactions.filter((t2) => ["out", "in"].includes(t2.id)).map((t2) => [t2.id, t2.category, t2.filedAs]),
    [["out", "Transfer", "Shopping"], ["in", "Transfer", void 0]],
    "money moved between your own accounts is a transfer, whatever the bank called it"
  );
  assert.equal(spendingWeek(moved, day).spent, 16.06, "and it isn’t spending money");
  assert.equal(at([tx("out", "2026-11-10", "main", "DDA DEBIT", -1070, "Shopping")]).transactions.find((t2) => t2.id === "out").category, "Shopping", "with nothing coming in, it stays what it was");
  assert.equal(at([tx("out", "2026-11-03", "main", "DDA DEBIT", -1070, "Shopping"), tx("in", "2026-11-10", "bills", "DDA CREDIT", 1070, "Transfer")]).transactions.find((t2) => t2.id === "out").category, "Shopping", "nor a week apart");
  const orchard = tx("orchard", "2026-11-10", "main", "PAY APP SENT ANYTOWN 7788", -362.15, "Transfer");
  const orbitnet = tx("s0", "2026-11-02", "bills", "ORBITNET", -10, "Utilities");
  const sent = withMoneySent(at([orchard, orbitnet]));
  assert.deepEqual(["category", "filedAs"].map((k) => sent.transactions.find((t2) => t2.id === "orchard")[k]), ["Money sent", "Transfer"], "a transfer to someone else is money sent");
  assert.deepEqual(unexpectedThisWeek(sent, day).tx.map((t2) => t2.id), ["orchard"], "and shows as unexpected");
  assert.equal(spendingWeek(sent, day).spent, 16.06, "(not as spending money: what it paid for isn’t known)");
  const stays = (list, id) => withMoneySent(at([...list, orbitnet])).transactions.find((t2) => t2.id === id).category;
  assert.equal(stays([tx("x", "2026-11-10", "main", "TO CHECKING ••2222", -1070, "Transfer")], "x"), "Transfer", "one naming another of your accounts is a transfer, before its other side comes in");
  assert.equal(stays([tx("x", "2026-11-10", "main", "ONLINE TRANSFER", -1070, "Transfer"), tx("y", "2026-11-11", "bills", "ONLINE TRANSFER", 1070, "Transfer")], "x"), "Transfer", "and one whose other side came in");
  assert.equal(stays([tx("x", "2026-11-10", "main", "TRANSFER TO 1111", -50, "Transfer")], "x"), "Money sent", "(its own account’s digits don’t count)");
  assert.equal(stays([{ ...orchard, edited: true }], "orchard"), "Transfer", "one filed as a transfer by hand stays one");
  const ddaPending = { ...tx("dda", "2026-11-10", "main", "DDA DEBIT", -42.11, "Transfer"), pending: true };
  const pend = withMoneySent(at([ddaPending, orbitnet]));
  assert.equal(pend.transactions.find((t2) => t2.id === "dda").category, PENDING_BUY, 'a pending "DDA DEBIT" is a purchase waiting to post');
  assert.equal(spendingWeek(pend, day).spent, Math.round((16.06 + 42.11) * 100) / 100, "and counts as spending money");
  assert.deepEqual(unexpectedThisWeek(pend, day).tx, [], "(not unexpected)");
  assert.equal(stays([{ ...ddaPending, pending: false }], "dda"), "Money sent", "(once posted with no name, it’s money sent)");
  assert.equal(stays([{ ...orchard, source: "import" }], "orchard"), "Transfer", "(and one from the old data files, filed by hand too)");
  assert.equal(stays([{ ...orchard, date: "2026-11-01" }], "orchard"), "Transfer", "one from before the app saw the other account’s money could have gone there");
  assert.equal(withMoneySent(at([orchard])).transactions.find((t2) => t2.id === "orchard").category, "Transfer", "(as can one when it hasn’t seen any)");
  const manual = at([orchard, orbitnet]);
  manual.profile.accounts = [manual.profile.accounts[0], { ...manual.profile.accounts[1], live: false }];
  assert.equal(withMoneySent(manual).transactions.find((t2) => t2.id === "orchard").category, "Transfer", "or when that account isn’t linked");
  assert.equal(assemble({ today: day, settings: {}, accounts: [{ id: "main", name: "Checking 1111", balance: 100, asOf: day }], transactions: [orchard] }).transactions[0].category, "Money sent", "(what every page uses)");
  const learn = makeCategorizer({}, [{ description: "DDA DEBIT", category: "Shopping" }, { description: "FUEL STOP 0412", category: "Gas stations" }]);
  assert.equal(learn({ name: "DDA DEBIT", category: "TRANSFER_OUT" }), "Transfer", '"DDA DEBIT" says nothing: the bank’s own category');
  assert.equal(learn({ name: "FUEL STOP 0412", category: "FOOD_AND_DRINK" }), "Gas stations", "a merchant is still remembered");
  assert.equal(makeCategorizer()({ name: "ATM WITHDRAWAL 0412", category: "TRANSFER_OUT", detailed: "TRANSFER_OUT_WITHDRAWAL" }), "Cash", "cash out of the ATM is spending money, not a transfer");
  const water = { id: "water", name: "WA Lakeside Water", amount: 76.12, dueDays: [9], paidFrom: "bills", category: "Utilities" };
  for (const name of ["WASHINGTON-LAKE", "WASHINGTON-LAKES PAYMENT"]) {
    const w = at([tx("w", "2026-11-10", "bills", name, -86.72, "Shopping")], [water]);
    const bill2 = w.bills[0];
    assert.ok(!bill2.late && bill2.lastPaid?.amount === 86.72, `"${name}" is the water bill, paid`);
    assert.deepEqual([w.transactions.find((t2) => t2.id === "w").category, w.transactions.find((t2) => t2.id === "w").filedAs], ["Utilities", "Shopping"]);
    assert.equal(spendingWeek(w, day).spent, 16.06, "and not spending money");
  }
  {
    const hd = { id: "garden", name: "Garden card", lender: "Westfield", type: "card", balance: 0, balanceAsOf: "2026-11-26", apr: 0.2724, payment: 29, minimum: 29, dueDay: 25, autopay: true, paidFrom: "bills" };
    const base = at([tx("chk", "2026-11-10", "bills", "CHECK 4580", -1160.31, "Shopping")]);
    const paid = withActualBills({ ...base, debts: [hd], cardTx: [{ id: "c1", target: "garden", date: "2026-11-08", description: "Payment", amount: 1160.31, category: "Debt payment" }] });
    const chk = paid.transactions.find((t2) => t2.id === "chk");
    assert.deepEqual([chk.forDebt, chk.category], ["garden", "Debt payment"], "a payment on the card’s own records is the bank’s debit of the same amount");
    assert.equal(spendingWeek(paid, day).spent, 16.06, "(not spending money)");
    assert.equal(paid.debts[0].balance, 0, "and the card stays paid off");
    const notIt = withActualBills({ ...base, debts: [hd], cardTx: [{ id: "c1", target: "garden", date: "2026-10-20", description: "Payment", amount: 1160.31, category: "Debt payment" }] });
    assert.ok(!notIt.transactions.find((t2) => t2.id === "chk").forDebt, "(not one weeks apart)");
  }
  const other = at([tx("w", "2026-11-10", "bills", "WASHINGTON TOLL BRIDGE", -86.72, "Shopping")], [water]);
  assert.ok(!other.bills[0].lastPaid && !other.transactions.find((t2) => t2.id === "w").forBill, "another Washington name isn’t it");
  const streamco = { id: "streamco", name: "StreamCo", amount: 18.72, dueDays: [28], paidFrom: "main", category: "Subscriptions" };
  const h = at([tx("h1", "2026-10-28", "main", "StreamCo", -18.72, "Subscriptions"), tx("h2", "2026-11-09", "main", "StreamCo", -21.68, "Subscriptions")], [streamco]);
  assert.deepEqual([h.bills[0].dueDays, h.bills[0].movedFrom, h.bills[0].amount], [[9], [28], 21.68]);
  assert.deepEqual(unexpectedThisWeek(h, day).tx, [], "not unexpected");
  assert.deepEqual(cashEvents(h, day, "2026-12-31").filter((e) => e.id === "streamco").map((e) => e.date), ["2026-12-09"], "next on Dec 9, not Nov 28 too");
  const extra = at([tx("h1", "2026-10-28", "main", "StreamCo", -18.72, "Subscriptions"), tx("ppv", "2026-11-09", "main", "StreamCo", -5.99, "Subscriptions")], [streamco]);
  assert.deepEqual(extra.bills[0].dueDays, [28], "a small extra charge doesn’t move it");
}
section("What moved the debt line");
{
  const hist = [
    { date: "2026-11-04", debt: 1e3 },
    { date: "2026-11-06", debt: 1500, parts: { hd: 1013.01, buildmart: 2958.04, heloc: 49e3 } },
    { date: "2026-11-07", debt: 1520, parts: { hd: 1187.28, buildmart: 2721.82, heloc: 49015.09 } }
  ];
  const debts = [{ id: "hd", name: "Garden card", balance: 1187.28 }, { id: "buildmart", name: "Buildmart card", balance: 2721.82 }, { id: "heloc", name: "Home equity line", balance: 49027.52 }];
  assert.deepEqual(
    debtMoves(hist, debts, "2026-11-08", "2026-11-06", "2026-11-07").moves.map((m) => [m.name, m.change]),
    [["Buildmart card", -236.22], ["Garden card", 174.27], ["Home equity line", 15.09]],
    "a day: each card against the day before, biggest first"
  );
  assert.deepEqual(debtMoves(hist, debts, "2026-11-08", "2026-11-07", "2026-11-08").moves, [{ id: "heloc", name: "Home equity line", change: 12.43 }], "today: the balances shown now");
  assert.deepEqual(debtMoves(hist, debts, "2026-11-08", "2026-10-30", "2026-11-08").since, "2026-11-06", "a range from before the balances were kept says where they start");
  assert.deepEqual(debtMoves(hist.slice(0, 1), debts, "2026-11-08", "2026-10-30", "2026-11-08"), { moves: [] }, "none kept yet: nothing to say");
  assert.deepEqual(debtMoves(hist, debts.slice(0, 1), "2026-11-08", "2026-11-06", "2026-11-07").moves.map((m) => m.id), ["hd"], "only cards the person sees are named");
}
section("Entries in src/updates.js, and estimated balances");
{
  const udb = sqlite(new DatabaseSync(":memory:"));
  await ensureSchema(udb);
  await importOnce(udb, { seed, today: TODAY });
  await upgradeData(udb);
  const uctx = { db: udb, kv: sqlKv(udb), env: {}, today: () => TODAY, defer: () => {
  } };
  const store0 = await getDoc(udb, "debt", "store-card");
  const visa0 = await getDoc(udb, "debt", "visa");
  await putDoc(udb, "debt", "store-card", { ...store0, balance: 1234.56, balanceAsOf: TODAY, autoBalance: true, lastActual: { balance: store0.balance, date: store0.balanceAsOf } });
  await putDoc(udb, "debt", "visa", { ...visa0, link: "acc-visa", autoBalance: true });
  assert.equal(await upgradeData(udb), true);
  const store1 = await getDoc(udb, "debt", "store-card");
  assert.deepEqual([store1.balance, store1.balanceAsOf], [store0.balance, store0.balanceAsOf], "an estimated balance goes back to the last real one");
  assert.ok(!("autoBalance" in store1) && !("lastActual" in store1) && !("autoBalance" in await getDoc(udb, "debt", "visa")));
  assert.equal(await upgradeData(udb), false, "and only once");
  await putDoc(udb, "debt", "visa", visa0);
  assert.equal(new Set(UPDATES.map((u) => u.id)).size, UPDATES.length, "ids in src/updates.js are unique");
  assert.equal(await applyUpdates(uctx, UPDATES), UPDATES.length, "every entry in src/updates.js applies cleanly");
  const elec0 = await getDoc(udb, "utility", "electric");
  assert.equal(new Set(EXAMPLE_UPDATES.map((u) => u.id)).size, EXAMPLE_UPDATES.length, "ids in the example are unique");
  assert.equal(await applyUpdates(uctx, EXAMPLE_UPDATES), EXAMPLE_UPDATES.length, "every entry in examples/updates.example.js applies to the demo household");
  assert.equal(await applyUpdates(uctx, EXAMPLE_UPDATES), 0, "each entry runs once");
  const store2 = await getDoc(udb, "debt", "store-card");
  assert.deepEqual([store2.balance, store2.balanceAsOf, store2.minimum, store2.apr], [1052.4, "2027-01-02", 40, store0.apr], "a statement; fields an entry leaves out stay as they were");
  assert.deepEqual([(await getDoc(udb, "debt", "visa")).apr, (await getDoc(udb, "debt", "visa")).aprSource], [0.2649, "actual"]);
  const water = await getDoc(udb, "bill", "water");
  assert.deepEqual([water.billAmount, water.billFor, water.amount], [96.18, "2027-01-10", 90], "an invoice sets that due date’s amount; the usual amount stays for the next ones");
  const elec = await getDoc(udb, "utility", "electric");
  assert.deepEqual(elec.months["2026-12"], { usage: 802, amount: 131.77, actual: true, estimate: elec0.months["2026-12"].amount }, "a utility month: what was estimated for it stays");
  assert.deepEqual(elec.months["2027-01"], { ...elec0.months["2027-01"], actual: false }, "the other months stay as they were");
  assert.equal((await getDoc(udb, "bill", "gym")).amount, 25, "a new bill");
  assert.deepEqual((await getDoc(udb, "debt", "medical-plan")).start, { balance: 640, date: TODAY }, "a new debt starts its paid-down bar from what it owes");
  assert.deepEqual([(await getDoc(udb, "note", "n1")).done, (await getDoc(udb, "note", "n2")).done], [true, true], "a to-do that’s done is ticked off");
  assert.equal((await getTx(udb, "upd-2027-01-09-cash-purchase-0"))?.amount, -32.5, "and a transaction");
  const withUpd = assemble(await readAll(uctx));
  assert.deepEqual(cashEvents(withUpd, "2027-01-01", "2027-01-31").filter((e) => e.id === "electric").map((e) => [e.date, e.amount, e.estimated]), [["2027-01-15", -131.77, false]], "December’s real bill is paid in January");
  await putDoc(udb, "note", "n1", { text: "Something else now", done: false });
  assert.equal(await applyUpdates(uctx, [{ id: "test-notes", notes: { n1: { done: true, ifText: "Call the internet" }, gone: { done: true } }, bills: { phone: { notes: "checked" } } }]), 1);
  assert.equal((await getDoc(udb, "note", "n1")).done, false, "a to-do reworded since is left alone");
  assert.equal((await getDoc(udb, "bill", "phone")).notes, "checked", "and the rest of the entry still applies");
  const odb = sqlite(new DatabaseSync(":memory:"));
  await ensureSchema(odb);
  await importOnce(odb, { seed, today: TODAY });
  await odb.run("INSERT INTO docs (kind, id, owner, private, pos, data, updated) VALUES ('member', 'm-own', 'joint', 0, 0, ?, ?)", [JSON.stringify({ name: "Owner", role: "owner" }), (new Date()).toISOString()]);
  const octx = { ...uctx, db: odb, kv: sqlKv(odb) };
  assert.equal(await applyUpdates(octx, EXAMPLE_UPDATES.filter((u) => u.id === "2027-01-06-new-gym")), 1);
  assert.deepEqual({ ...await odb.first("SELECT owner, private FROM docs WHERE kind = 'bill' AND id = 'gym'") }, { owner: "m-own", private: 0 }, "a record added this way is the household owner’s, shared");
  const quiet = console.error;
  console.error = () => {
  };
  assert.equal(await applyUpdates(octx, [
    { id: "test-new-loan", debts: { "test-loan": { new: true, name: "Test loan", balance: 1e3, apr: 0.1, payment: 50, dueDay: 10, paidFrom: "checking" } } },
    { id: "test-clash", debts: { checking: { new: true, name: "Clash", balance: 5, apr: 0.1, payment: 5, dueDay: 1 } } }
  ]), 1);
  console.error = quiet;
  assert.deepEqual((await getDoc(odb, "debt", "test-loan")).start, { balance: 1e3, date: TODAY });
  assert.equal(await getDoc(odb, "debt", "checking"), null, "a debt can’t take an account’s id");
  const checkDay = "2026-12-01";
  const viaCheck = withMoneySent(withActualBills({
    today: checkDay,
    utilities: {},
    history: [],
    subscriptions: [],
    notes: [],
    cardTx: [{ id: "own-pay", target: "store-card", account: "store-card", date: "2026-11-28", description: "PAYMENT - THANK YOU", amount: 29, category: "Debt payment" }],
    profile: { accounts: [{ id: "checking", name: "Checking 1111", balance: 2e3, asOf: checkDay, live: true }, { id: "savings", name: "Savings 2222", balance: 300, asOf: checkDay, live: true }], incomes: [], everydayCategories: [], asOf: checkDay },
    bills: [],
    debts: [{ ...store0, id: "store-card" }],
    transactions: [
      { id: "chk", date: "2026-11-30", account: "checking", description: "CHECK 1234", amount: -29, category: "Transfer", source: "plaid", pending: false, edited: false },
      { id: "s0", date: "2026-11-20", account: "savings", description: "Streaming", amount: -10, category: "Subscriptions", source: "plaid" },
      { id: "s1", date: "2026-11-20", account: "checking", description: "Fuel Stop", amount: -10, category: "Gas stations", source: "plaid" }
    ]
  })).transactions.find((t2) => t2.id === "chk");
  assert.deepEqual([viaCheck.forDebt, viaCheck.category, viaCheck.filedAs], ["store-card", "Debt payment", "Transfer"], "a card paid by check: the same amount as the card’s own record of a payment");
  const errors = console.error;
  console.error = () => {
  };
  const bad = [
    { id: "no-such-card", debts: { nope: { balance: 1 } } },
    { id: "bad-rate", debts: { visa: { apr: 2 } } },
    { id: "with-tx", tx: [{ date: "2026-11-01", description: "Interest charge", amount: -21.37, account: "store-card", category: "Fees" }] },
    { id: "taken-id", bills: { gym: { new: true, name: "Gym again", amount: 1, dueDays: [1] } } },
    { id: "bad-new", bills: { "yearly-thing": { new: true, name: "Yearly thing", amount: 5, everyMonths: 12, dueDays: [1] } } }
  ];
  assert.equal(await applyUpdates(uctx, bad), 1, "entries that don’t check out are skipped, not half-applied");
  console.error = errors;
  assert.equal((await getDoc(udb, "bill", "gym")).amount, 25, "a new record with a taken id isn’t an edit of that one");
  assert.equal(await getDoc(udb, "bill", "yearly-thing"), null);
  assert.equal((await getDoc(udb, "debt", "visa")).apr, 0.2649);
  assert.equal((await getTx(udb, "upd-with-tx-0"))?.amount, -21.37);
  assert.equal(await applyUpdates(uctx, bad.slice(2, 3)), 0, "the one that applied runs once");
  const visa = await getDoc(udb, "debt", "visa");
  const later = addDays(visa.balanceAsOf, 3);
  for (const r2 of await udb.all("SELECT id FROM docs WHERE kind = 'account'")) await putDoc(udb, "account", r2.id, { ...await getDoc(udb, "account", r2.id), asOf: later });
  await udb.batch([upsertTxSql([{ id: "p-visa-extra", account: "checking", date: addDays(visa.balanceAsOf, 2), description: "SAMPLE BANK VISA ONLINE PMT", amount: -140, category: "Debt payment", source: "plaid" }])]);
  await snapshot(udb, later);
  const shownNow = assemble(await readAll({ ...uctx, today: () => later }));
  assert.equal(shownNow.debts.find((d) => d.id === "visa").balance, Math.round((visa.balance - 140) * 100) / 100, "a payment after a card’s balance was read comes off it on the Debts page");
  assert.equal((await udb.first("SELECT debt FROM history WHERE date = ? AND scope = 'all'", [later])).debt, totals(shownNow.debts).all, "and the history’s point for the day is the same total");
  assert.equal((await getDoc(udb, "debt", "visa")).balance, visa.balance, "the stored balance (from the statement) stays as it was");
  const car0 = await getDoc(udb, "debt", "car");
  await putDoc(udb, "debt", "car", { ...car0, balance: 1e4, balanceAsOf: "2026-09-25", dueDayEstimated: true });
  const car = (d) => d.debts.find((x) => x.id === "car");
  const shownCar = car(assemble(await readAll(uctx)));
  const interest = Math.round(1e4 * 0.069 / 365 * 30 * 100) / 100;
  assert.deepEqual(
    [shownCar.balance, shownCar.interestSince, shownCar.workedOutTo, shownCar.paidSince],
    [Math.round((1e4 + interest - 285) * 100) / 100, interest, "2026-10-25", [{ date: "2026-10-25", amount: 285 }]],
    "a loan with its real rate: each payment pays the interest since the one before first, and the rest comes off"
  );
  assert.equal(shownCar.dueDayEstimated, false, "an autopay on the guessed due day confirms it");
  await udb.run("UPDATE tx SET date = date(date, '-7 days') WHERE description = 'AUTO LENDER LOAN PMT'");
  assert.equal(car(assemble(await readAll(uctx))).dueDayEstimated, true, "one a week off doesn’t");
}
section("Each payday's transfers put the money where its bills are");
{
  const day = "2026-11-10";
  const tx = (id, date, account, description, amount, category, more = {}) => ({ id, date, account, description, amount, category, pending: false, edited: false, source: "plaid", note: "", ...more });
  const at = ({ main, bills, more = [], checks: checks2 = {}, electric = 300, bankAt = null }) => withDoneSteps(withMoneySent(withActualBills(withActualPay(withOwnTransfers({
    today: day,
    utilities: {},
    history: [],
    subscriptions: [],
    notes: [],
    cardTx: [],
    checks: checks2,
    links: { items: bankAt ? [{ item_id: "i1", institution: "Example Bank", bankAt }] : [], accounts: [{ account_id: "a1", item_id: "i1" }, { account_id: "a2", item_id: "i1" }] },
    profile: {
      incomes: [{ id: "p", name: "Paycheck", amount: 1816.06, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-10-07", account: "main" }],
      weeklyEveryday: 500,
      everydayAccount: "main",
      everydayCategories: ["Gas stations", "Shopping"],
      roundTo: 10,
      emergencyFund: { target: 2e3, floor: 1500, maxPerPayday: 500, account: "bills", buffer: { amount: 200, account: "main" } },
      accounts: [{ id: "main", name: "Checking 1111", balance: main, asOf: day, live: true, link: "a1" }, { id: "bills", name: "Checking 2222", balance: bills, asOf: day, live: true, link: "a2" }],
      notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
      openItems: [],
      asOf: day
    },
    bills: [{ id: "electric", name: "Ridge Power", amount: electric, dueDays: [16], paidFrom: "main" }, { id: "water", name: "WA Lakeside Water", amount: 80, dueDays: [13], paidFrom: "bills" }],
    debts: [{ id: "buildmart", name: "Buildmart card", lender: "Northgate", balance: 3e3, balanceAsOf: day, apr: 0.3, payment: 104, minimum: 104, dueDay: 2, autopay: true, paidFrom: "bills" }],
    transactions: [tx("pay", day, "main", "PAYROLL", 1816.06, "Income"), ...more]
  })))));
  const first = (d) => paydayPlan(d, day, 2).paydays[0];
  const xfer = (p2) => p2.transfers.find((t2) => t2.id === "bills")?.total || 0;
  const even = first(at({ main: 2016.06, bills: 2e3 }));
  assert.deepEqual([xfer(even), even.keep.total, even.extras.map((x) => x.amount)], [1010, 806.06, [930]], "the paycheck pays 2222’s water and the Buildmart extra");
  const over = first(at({ main: 1716.06, bills: 2300 }));
  assert.deepEqual([over.extras, over.ef, over.billsTotal, over.spending], [even.extras, even.ef, even.billsTotal, even.spending], "what the payday pays is the same");
  assert.deepEqual([xfer(over), over.keep.total], [710, 1106.06], "and the money goes where it’s short");
  assert.ok(over.transfers[0].parts.some(([k, v]) => k === "already in it" && v === -300), "saying why");
  const under = first(at({ main: 2316.06, bills: 1700 }));
  assert.deepEqual([xfer(under), under.keep.total, under.extras], [1310, 506.06, even.extras], "and the other way: 2222 short, 1111 with extra");
  const short = first(at({ main: 2016.06, bills: 2e3, electric: 1500 }));
  assert.ok(short.short > 200 && !short.transfers.length, `the fund in 2222 covers the dip (short ${short.short})`);
  assert.deepEqual(short.moves.map((m) => [m.id, m.total]), [["bills", 180]], "and $180 of it moves to 1111 (rounded down)");
  const checks = { "2026-11-11": { "xfer-bills": { amount: 1010, from: "main", to: "bills", since: "2026-11-09", on: day }, "extra-buildmart": { amount: 930, from: "bills", to: "buildmart", since: "2026-11-09", on: day } } };
  const ticked = first(at({ main: 2016.06, bills: 2e3, checks }));
  assert.deepEqual([xfer(ticked), ticked.keep.total, ticked.extras.map((x) => x.amount)], [1010, 806.06, [930]], "ticked off: the payday’s card stays the same");
  const banked = first(at({ main: 1006.06, bills: 2080, checks, more: [tx("o", day, "main", "TO CHECKING ••2222", -1010, "Transfer"), tx("i", day, "bills", "FROM CHECKING ••1111", 1010, "Transfer"), tx("x", day, "bills", "NORTHGATE BANK PAYMENT", -930, "Debt payment")] }));
  assert.deepEqual([xfer(banked), banked.keep.total], [1010, 806.06], "and once the bank shows them too");
  const ticked4pm = { "2026-11-11": { "xfer-bills": { amount: 1010, from: "main", to: "bills", since: "2026-11-09", on: day, at: "2026-11-10T21:00:00.000Z" } } };
  const early = at({ main: 1006.06, bills: 3010, checks: ticked4pm, bankAt: "2026-11-10T21:20:00.000Z" });
  assert.deepEqual(early.profile.accounts.map((a) => a.balance), [1006.06, 3010], "the balances aren’t moved again");
  assert.deepEqual([xfer(first(early)), early.done[0].pending], [1010, false], "and the payday’s card stays the same");
  const before = at({ main: 2016.06, bills: 2e3, checks: ticked4pm, bankAt: "2026-11-10T20:30:00.000Z" });
  assert.deepEqual([before.profile.accounts.map((a) => a.balance), xfer(first(before))], [[1006.06, 3010], 1010]);
  const older = { "2026-11-11": { "xfer-bills": { amount: 1010, from: "main", to: "bills", since: "2026-11-09", on: day } } };
  assert.deepEqual(at({ main: 1006.06, bills: 3010, checks: older, bankAt: "2026-11-11T13:00:00.000Z" }).profile.accounts.map((a) => a.balance), [1006.06, 3010]);
  assert.deepEqual(at({ main: 2016.06, bills: 2e3, checks: older, bankAt: "2026-11-10T21:20:00.000Z" }).profile.accounts.map((a) => a.balance), [1006.06, 3010], "(the same day: can’t tell, so it counts)");
  assert.deepEqual(first(at({ main: 2016.06, bills: 3019.84 })).moves, [], "nothing to move: its extra covers the water and extra payment");
  assert.equal(xfer(first(at({ main: 2006.22, bills: 2009.84 }))), 1010, "$9.84 there: $1,000.16 to move, rounded up as always");
  assert.equal(xfer(first(at({ main: 1991.06, bills: 2025 }))), 990, "$25 there: a little less moved in");
  const gas = at({
    main: 1976.06,
    bills: 2e3,
    checks: { "2026-11-11": { "extra-buildmart": { amount: 40, from: "main", to: "buildmart", since: "2026-11-09", on: day } } },
    more: [tx("g", day, "main", "FUEL STOP", -40, "Gas stations")]
  });
  assert.equal(gas.transactions.find((t2) => t2.id === "g").category, "Gas stations", "gas for $40.00 isn’t the $40 extra payment");
  assert.ok(gas.profile.accounts.find((a) => a.id === "main").notYet, "which the bank hasn’t shown yet");
  const pend = at({
    main: 966.06,
    bills: 2e3,
    checks: { "2026-11-11": { "xfer-bills": { amount: 1070, from: "main", to: "bills", since: "2026-11-09", on: day } } },
    more: [tx("dda", day, "main", "DDA DEBIT", -1070, "Shopping", { pending: true })]
  });
  assert.equal(pend.profile.accounts.find((a) => a.id === "main").balance, 966.06, "a pending transfer filed like a purchase is the step: not taken out twice");
  const weekly = { "2026-11-04": { "xfer-bills": { amount: 620, from: "main", to: "bills", since: "2026-11-02", on: "2026-11-03" } }, "2026-11-11": { "xfer-bills": { amount: 620, from: "main", to: "bills", since: "2026-11-09", on: day } } };
  const two = at({ main: 1416.06, bills: 2600, checks: weekly, more: [
    tx("o1", "2026-11-03", "main", "TO CHECKING ••2222", -620, "Transfer"),
    tx("i1", "2026-11-03", "bills", "FROM CHECKING ••1111", 620, "Transfer"),
    tx("o2", day, "main", "TO CHECKING ••2222", -620, "Transfer"),
    tx("i2", day, "bills", "FROM CHECKING ••1111", 620, "Transfer")
  ] });
  assert.deepEqual(two.done.map((x) => [x.payday, x.pending]), [["2026-11-04", false], ["2026-11-11", false]], "each week’s transfer is found");
  assert.equal(two.profile.accounts.find((a) => a.id === "bills").balance, 2600, "and nothing is counted twice");
}
section("Payments only the card's own records name; a smaller last payment");
{
  const day = "2026-11-12";
  const tx = (id, date, account, description, amount, category) => ({ id, date, account, description, amount, category, pending: false, edited: false, source: "plaid", note: "" });
  const at = (balance, pays, card2) => withActualBills({
    today: day,
    utilities: {},
    history: [],
    subscriptions: [],
    notes: [],
    cardTx: card2.map(([date, amount]) => ({ id: `c${date}`, date, amount, target: "boat", account: "boat" })),
    profile: { accounts: [{ id: "bills", name: "Checking 2222", balance: 2e3, asOf: day, live: true }], incomes: [], everydayCategories: [], asOf: day },
    bills: [],
    transactions: pays.map(([date, amount], i) => tx(`f${i}`, date, "bills", "HARBOR LOAN PAYMENT", -amount, "Debt payment")),
    debts: [{ id: "boat", name: "Fishing boat", lender: "Harbor Bank", link: "acc-boat", balance, balanceAsOf: day, apr: 0.0875, payment: 120, minimum: 98.7, dueDay: 10, autopay: true, paidFrom: "bills" }]
  }).debts[0];
  const paid = at(2900, [["2026-10-10", 120], ["2026-11-10", 120]], [["2026-10-10", 120], ["2026-11-10", 120]]);
  assert.equal(paid.late, void 0, 'a payment only the loan’s own records name ("HARBOR LOAN PAYMENT") has gone out: not late');
  assert.equal(at(2900, [["2026-10-10", 120]], [["2026-10-10", 120]]).late?.[0].date, "2026-11-10", "one that hasn’t is still on its way");
  assert.equal(at(0.39, [["2026-10-10", 120], ["2026-11-10", 49.28]], [["2026-10-10", 120], ["2026-11-10", 49.28]]).late, void 0, "a last payment that left next to nothing owed was made");
}
section("Category rules, occasions, every few months on the 31st");
{
  const file = makeCategorizer({ lance: "Debt payment", ".com": "Shopping" });
  assert.equal(file({ name: "POS PURCHASE FREELANCE MARKET", category: "FOOD_AND_DRINK", detailed: "FOOD_AND_DRINK_GROCERIES" }), "Groceries and household", '"lance" doesn’t match the middle of FREELANCE');
  assert.equal(file({ name: "LANCE CREDIT CRD AUTOPAY", category: "LOAN_PAYMENTS" }), "Debt payment");
  assert.equal(file({ name: "Lance.com payment" }), "Debt payment");
  assert.equal(file({ name: "WWW.EXAMPLE.COM" }), "Shopping", "a rule that starts with a dot matches anywhere");
  const rdb = sqlite(new DatabaseSync(":memory:"));
  await ensureSchema(rdb);
  await putDoc(rdb, "settings", "household", { categoryRules: { lance: "Debt payment" } });
  const raw = JSON.stringify({ category: "TRANSPORTATION", detailed: "TRANSPORTATION_GAS" });
  await rdb.batch([upsertTxSql([
    { id: "r1", account: "main", date: "2026-11-20", description: "FUEL STOP 0412 FREELANCE", amount: -40, category: "Debt payment", source: "plaid", raw },
    { id: "r2", account: "main", date: "2026-11-20", description: "GOFUEL 88 FREELANCE", amount: -30, category: "Debt payment", source: "plaid", raw, edited: 1 },
    { id: "r3", account: "main", date: "2026-11-20", description: "LANCE CREDIT CRD AUTOPAY", amount: -79, category: "Debt payment", source: "plaid", raw: JSON.stringify({ category: "LOAN_PAYMENTS" }) }
  ])]);
  await upgradeData(rdb);
  assert.deepEqual((await rdb.all("SELECT id, category FROM tx ORDER BY id")).map((r2) => [r2.id, r2.category]), [["r1", "Gas stations"], ["r2", "Debt payment"], ["r3", "Debt payment"]]);
  assert.equal(nextOccurrence({ nextDue: "2026-08-31", everyMonths: 6 }, "2026-09-01"), "2027-02-28");
  assert.equal(nextOccurrence({ nextDue: "2026-08-31", everyMonths: 6 }, "2027-03-01"), "2027-08-31");
  const day = "2026-12-13";
  const xmas = (spent) => withActualBills({
    today: day,
    utilities: {},
    history: [],
    subscriptions: [],
    notes: [],
    cardTx: [],
    debts: [],
    profile: {
      accounts: [{ id: "main", name: "Checking 1111", balance: 1500, asOf: day, live: true }],
      incomes: [{ id: "p", name: "Pay", amount: 1816.06, frequency: "weekly", weekday: "Wednesday", firstPayDate: "2026-10-07", account: "main" }],
      everydayCategories: [],
      weeklyEveryday: 500,
      everydayAccount: "main",
      roundTo: 10,
      emergencyFund: { target: 1e3, floor: 500, maxPerPayday: 500, account: "main", buffer: { amount: 0 } },
      notify: { daysAhead: 3, cashLookaheadDays: 14 },
      asOf: day
    },
    bills: [{ id: "holidays", name: "Holidays", amount: 500, dueDays: [25], everyMonths: 12, nextDue: "2026-12-25", occasion: true, category: "Occasions", paidFrom: "main" }],
    transactions: spent.map(([date, amount], i) => ({ id: `o${i}`, date, account: "main", description: "TARGET", amount: -amount, category: "Occasions" }))
  });
  const gifts = xmas([["2026-12-12", 165.42]]);
  assert.deepEqual(["billAmount", "billFor", "spentToward"].map((k) => gifts.bills[0][k]), [334.58, "2026-12-25", 165.42]);
  assert.equal(cashEvents(gifts, day, "2026-12-26").find((e) => e.id === "holidays").amount, -334.58, "Dec 25 plans what’s left, not the whole $500 again");
  const sa = (d) => paydayPlan(d, day, 2).paydays[0].setAsides.find((x) => x.name === "Holidays");
  assert.ok(sa(gifts).total === 334.58 && sa(xmas([])).total === 500, "and the set-aside is for what’s left");
  assert.equal(xmas([["2026-10-01", 100]]).bills[0].billAmount, void 0, "something from months before isn’t for it");
  const d0 = xmas([]);
  const spirit = withActualBills({
    ...d0,
    bills: d0.bills.map(({ billAmount, billFor, spentToward, ...b2 }) => b2),
    transactions: [{ id: "x", date: "2026-11-30", account: "main", description: "Party Store Holida", amount: -116.29, category: "Shopping", source: "plaid" }],
    profile: { ...d0.profile, everydayCategories: ["Shopping"] }
  });
  assert.deepEqual([spirit.transactions[0].category, spirit.bills[0].spentToward], ["Shopping", void 0], "a holiday store isn’t the holiday presents fund");
  assert.equal(spendingWeek(spirit, "2026-11-30").spent, 116.29, "it’s spending money");
}
section("The budget math on the imported data");
const data = assemble(await ok("GET", "/api/data"));
const b = budget(data);
const t = totals(data.debts);
const plan = payoffPlan(data);
console.log(`Income ${money(b.income)} | bills ${money(b.bills)} | debt payments ${money(b.debtPayments)} | everyday ${money(b.everyday)} | left over ${money(b.leftover)}`);
console.log(`Debt ${money(t.all)} (cards ${money(t.cards)}) | pool ${money(plan.pool)}/month`);
for (const d of plan.order) console.log(`  ${d.name.padEnd(18)} ${String((d.apr * 100).toFixed(2) + "%").padStart(7)}  paid off ${d.paidOff ? monthLabel(d.paidOff) : "never"}`);
console.log(`Debt-free ${plan.debtFree ? monthLabel(plan.debtFree) : "not within 10 years"} | total interest ${money(plan.totalInterest)}`);
const asOf = data.profile.asOf;
const flow = cashOutlook(data, asOf, addDays(asOf, 14));
if (flow.length) console.log(`Cash flow next 14 days (with spending money): lowest ${money(Math.min(...flow.map((e) => e.balance)))}`);
for (const pd of paydayPlan(data, asOf, 2).paydays) console.log(`Payday ${pd.date}: extra ${pd.extras.map((x) => `${money(x.amount)} ${x.name}`).join(" + ") || "$0"}`);
const push = reminderPush(reminders(data, asOf));
console.log(`Notification today: ${push ? push.title : "(none)"}`);
if (seed) {
  const order = plan.order.map((d) => d.id);
  assert.ok(order.indexOf("car") < order.indexOf("visa"), "the car loan goes before the card it was put ahead of");
}
console.log(`
OK: ${data.debts.length} debts, ${data.bills.length} bills, ${data.transactions.length} transactions; all checks passed.`);
