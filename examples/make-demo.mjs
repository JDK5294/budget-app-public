// Makes a made-up household to try the app with on your own computer.
//
//   node examples/make-demo.mjs        writes public/data/ (dates are around today)
//   npx wrangler dev --var DEV_AUTH:1  starts the app with an empty local database,
//                                      which imports public/data/ on its first start
//
// Everything here is invented. Don't deploy with public/data/ in place: a new install imports it
// into its database on the first start, and you'd be budgeting a household that doesn't exist.
// Delete it when you're done (rm -r public/data .wrangler).
//
// The tests (scripts/check.mjs) use the same household on a fixed date: demoFiles("2026-10-30").

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The seven files, as text, for a household whose "today" is the given date (YYYY-MM-DD).
export function demoFiles(easternToday) {
const iso = (d) => d.toISOString().slice(0, 10);
const day = (n) => { const d = new Date(easternToday + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d; };
const today = iso(day(0));
const lastFriday = (() => { let n = 0; while (day(n).getUTCDay() !== 5) n--; return n; })();
const monthsAhead = (m, dom) => { const d = day(0); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + m); d.setUTCDate(dom); return iso(d); };
const ym = (m) => monthsAhead(m, 1).slice(0, 7);

// ---- Profile: pay, accounts, spending money, emergency fund ------------------------------------
const profile = {
  asOf: today,
  pay: { amount: 1580, frequency: "weekly", weekday: "Friday", account: "checking", firstPayDate: iso(day(lastFriday)) },
  accounts: [
    { id: "checking", name: "Everyday Checking", kind: "checking", last4: "1111", balance: 1240.55, asOf: today, role: "Pay lands here. Bills, card payments and spending money." },
    { id: "savings", name: "Savings", kind: "savings", last4: "2222", balance: 1850, asOf: today, role: "Emergency fund." }
  ],
  weeklyEveryday: 350,
  everydayAccount: "checking",
  everydayCategories: ["Groceries and household", "Dining out", "Gas stations", "Shopping", "Personal care", "Home improvement", "Auto", "Cash", "Other"],
  categoryRules: { "EXAMPLE EMPLOYER": "Income", "CORNER MARKET": "Groceries and household" },
  roundTo: 10,
  emergencyFund: { target: 3000, floor: 1000, maxPerPayday: 225, account: "savings", buffer: { account: "checking", amount: 225 } },
  rules: ["Pay the highest interest rate first.", "No new card balances."],
  notify: { daysAhead: 3, cashLookaheadDays: 14, staleTransactionsDays: 2, staleBalanceDays: 35, weeklyDigestDay: "Monday" },
  openItems: [
    { text: "Call the internet company about a cheaper plan", done: false },
    { text: "Set up autopay on the car loan", done: true }
  ]
};

// ---- Debts (apr is a fraction: 0.2499 is 24.99%) -----------------------------------------------
const debts = [
  {
    id: "visa", name: "Rewards Visa", lender: "Sample Bank", type: "card",
    balance: 3420.18, balanceAsOf: today, start: { balance: 4100, date: iso(day(-90)) },
    apr: 0.2499, aprSource: "actual", payment: 135, minimum: 95, limit: 6000,
    dueDay: 18, statementDay: 22, paidFrom: "checking", autopay: true, notes: ""
  },
  {
    id: "store-card", name: "Store card", lender: "Retail Credit Co", type: "card",
    balance: 1180, balanceAsOf: today, start: { balance: 1460, date: iso(day(-90)) },
    apr: 0.2774, aprSource: "actual", payment: 60, minimum: 40, limit: 2500,
    dueDay: 7, paidFrom: "checking", autopay: false,
    promos: [{ amount: 900, deadline: monthsAhead(5, 15), deferredInterest: 160 }],
    notes: "A 12-month no-interest purchase: pay it off before the deadline or the back interest is added."
  },
  {
    id: "car", name: "Car loan", lender: "Auto Lender", type: "loan",
    balance: 9850, balanceAsOf: today, start: { balance: 10600, date: iso(day(-90)) },
    apr: 0.069, aprSource: "actual", payment: 285, minimum: 285,
    dueDay: 25, paidFrom: "checking", autopay: true, notes: ""
  }
];

// ---- Bills (a utility's amount comes from utilities.json) ---------------------------------------
const bills = [
  { id: "rent", name: "Rent", category: "Housing", amount: 1275, everyMonths: 1, dueDays: [1], paidFrom: "checking", autopay: false },
  { id: "phone", name: "Phone", category: "Utilities", amount: 65, everyMonths: 1, dueDays: [12], paidFrom: "checking", autopay: true },
  { id: "internet", name: "Internet", category: "Utilities", amount: 60, everyMonths: 1, dueDays: [20], paidFrom: "checking", autopay: true },
  { id: "electric", name: "Electric", category: "Utilities", amount: 110, everyMonths: 1, dueDays: [15], paidFrom: "checking", autopay: true, utility: "electric" },
  { id: "water", name: "Water", category: "Utilities", amount: 90, everyMonths: 3, nextDue: monthsAhead(1, 10), dueDays: [10], paidFrom: "checking", autopay: false, estimated: true },
  { id: "car-insurance", name: "Car insurance", category: "Insurance", amount: 540, everyMonths: 6, nextDue: monthsAhead(2, 5), dueDays: [5], paidFrom: "checking", autopay: true },
  { id: "birthday", name: "Birthday presents", category: "Occasions", amount: 175, everyMonths: 12, nextDue: monthsAhead(3, 14), dueDays: [14], paidFrom: "checking", occasion: true }
];

// ---- Subscriptions (a list to decide on; "Charged to" is a debt's name) -------------------------
const subscriptions = [
  { name: "Music streaming", amount: 11.99, often: "Monthly", day: "3", chargedTo: "Rewards Visa", decision: "Keep", notes: "" },
  { name: "Video streaming", amount: 15.49, often: "Monthly", day: "21", chargedTo: "Rewards Visa", decision: "Cancel", notes: "Barely watched it last month." },
  { name: "Cloud storage", amount: 29.99, often: "Yearly", day: "Mar 9", chargedTo: null, decision: "", notes: "" }
];

// ---- Electric: last months are real bills, the rest are estimates --------------------------------
const kwh = [620, 580, 540, 610, 720, 810, 790, 640, 560, 605, 700, 760];
const months = {};
for (let m = -6; m <= 5; m++) {
  const usage = kwh[(m + 12) % 12];
  months[ym(m)] = { usage, amount: Math.round(usage * 0.16 * 100) / 100, ...(m < 0 ? { actual: true } : {}) };
}
const utilities = {
  electric: { name: "Electric", unit: "kWh", payMonthOffset: 1, payNote: "A month's usage is billed the next month.", rates: { "per kWh": 0.16 }, months, notes: ["Rates are made up."] }
};

// ---- Transactions: the last 8 weeks of checking ---------------------------------------------------
const tx = [];
const add = (n, description, amount, category) => { if (n <= 0) tx.push([iso(day(n)), "checking", description, amount, category]); };
for (let w = 0; w < 8; w++) {
  const fri = lastFriday - 7 * w;
  add(fri, "EXAMPLE EMPLOYER PAYROLL", 1580, "Income");
  add(fri + 1, "CORNER MARKET #12", -(92 + (w * 13) % 40 + 0.37), "Groceries and household");
  add(fri + 2, "FUEL STOP 88", -(38 + (w * 7) % 15 + 0.21), "Gas stations");
  add(fri + 3, "TACO PLACE", -(18 + (w * 3) % 9 + 0.5), "Dining out");
  add(fri + 4, "HARDWARE BARN", -(24 + (w * 11) % 30 + 0.99), "Home improvement");
  add(fri + 5, "CORNER MARKET #12", -(46 + (w * 5) % 20 + 0.12), "Groceries and household");
  if (w % 2 === 0) add(fri + 1, "ONLINE TRANSFER TO SAVINGS 2222", -75, "Transfer");
}
for (let m = -2; m <= 0; m++) {
  const on = (dom) => Math.round((new Date(monthsAhead(m, dom) + "T12:00:00Z") - day(0)) / 864e5);
  add(on(1), "EXAMPLE PROPERTY MGMT RENT", -1275, "Housing");
  add(on(12), "EXAMPLE WIRELESS", -65, "Utilities");
  add(on(15), "EXAMPLE POWER CO", -months[ym(m - 1)].amount, "Utilities");
  add(on(20), "EXAMPLE INTERNET", -60, "Utilities");
  add(on(18), "SAMPLE BANK VISA AUTOPAY", -135, "Debt payment");
  add(on(7), "RETAIL CREDIT CO PAYMENT", -60, "Debt payment");
  add(on(25), "AUTO LENDER LOAN PMT", -285, "Debt payment");
}
tx.sort((a, b) => a[0].localeCompare(b[0]));
const csv = (rows) => rows.map((r) => r.map((c) => (/[",]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(",")).join("\n") + "\n";
const transactions = csv([["date", "account", "description", "amount", "category"], ...tx.map((r) => [r[0], r[1], r[2], typeof r[3] === "number" ? r[3].toFixed(2) : r[3], r[4]])]);

// ---- History for the charts: what was owed and held each week -----------------------------------
const hist = [["date", "debt", "cash"]];
for (let w = 12; w >= 1; w--) hist.push([iso(day(-7 * w)), (14450 + w * 75).toFixed(2), (3300 + (w % 3) * 110).toFixed(2)]);

const json = (v) => JSON.stringify(v, null, 2) + "\n";
return {
  "profile.json": json(profile),
  "debts.json": json(debts),
  "bills.json": json(bills),
  "subscriptions.json": json(subscriptions),
  "utilities.json": json(utilities),
  "transactions.csv": transactions,
  "history.csv": csv(hist)
};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The app keeps US Eastern time, so "today" is the date there.
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const out = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "data");
  mkdirSync(out, { recursive: true });
  for (const [name, text] of Object.entries(demoFiles(today))) writeFileSync(join(out, name), text);
  console.log(`Made-up household written to ${out}\nNext: npx wrangler dev --var DEV_AUTH:1, then open http://localhost:8787\nDelete public/data/ and .wrangler/ before you deploy.`);
}
