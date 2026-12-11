import { merchantKey } from "../public/lib/plan.js";
const PLAID_CATEGORIES = {
  INCOME: "Income",
  TRANSFER_IN: "Transfer",
  TRANSFER_OUT: "Transfer",
  LOAN_PAYMENTS: "Debt payment",
  BANK_FEES: "Fees",
  FOOD_AND_DRINK: "Dining out",
  GENERAL_MERCHANDISE: "Shopping",
  HOME_IMPROVEMENT: "Home improvement",
  PERSONAL_CARE: "Personal care",
  MEDICAL: "Personal care",
  TRANSPORTATION: "Auto",
  TRAVEL: "Other",
  RENT_AND_UTILITIES: "Utilities",
  ENTERTAINMENT: "Shopping",
  GENERAL_SERVICES: "Other",
  GOVERNMENT_AND_NON_PROFIT: "Other"
};
const PLAID_DETAILED = {
  FOOD_AND_DRINK_GROCERIES: "Groceries and household",
  TRANSPORTATION_GAS: "Gas stations",
  GENERAL_MERCHANDISE_SUPERSTORES: "Groceries and household",
  GENERAL_MERCHANDISE_DISCOUNT_STORES: "Groceries and household",
  GENERAL_SERVICES_INSURANCE: "Insurance",
  ENTERTAINMENT_TV_AND_MOVIES: "Subscriptions",
  BANK_FEES_ATM_FEES: "Cash",
  TRANSFER_OUT_WITHDRAWAL: "Cash"
  // (cash out of the ATM is spending money)
};
const isAtmFee = (description) => /\batm\b/i.test(String(description || ""));
const BANK_TEXT = new Set([
  "dda",
  "pos",
  "ach",
  "debit",
  "credit",
  "purchase",
  "withdrawal",
  "deposit",
  "card",
  "checkcard",
  "pending",
  "recurring",
  "online",
  "transfer",
  "payment",
  "pmt",
  "web",
  "external",
  "electronic",
  "visa",
  "mastercard",
  "check",
  "mobile",
  "atm"
]);
const genericText = (key) => !key || key.split(" ").every((w) => BANK_TEXT.has(w));
const ruleMatches = (pattern, description) => {
  const p = String(pattern).toLowerCase();
  const d = String(description || "").toLowerCase();
  if (!p) return false;
  const wordy = /[a-z0-9]/.test(p[0]);
  for (let i = d.indexOf(p); i >= 0; i = d.indexOf(p, i + 1)) if (!wordy || i === 0 || !/[a-z0-9]/.test(d[i - 1])) return true;
  return false;
};
function makeCategorizer(rules = {}, past = []) {
  const seen = new Map();
  for (const t of past) {
    const k = merchantKey(t.description);
    if (!genericText(k) && t.category && t.category !== "Transfer") seen.set(k, t.category);
  }
  const list = Object.entries(rules).map(([pat, cat]) => [pat.toLowerCase(), cat]).sort((a, b) => b[0].length - a[0].length);
  return (t) => {
    const name = String(t.name ?? t.description ?? "").toLowerCase();
    for (const [pat, cat2] of list) if (ruleMatches(pat, name)) return cat2;
    const k = merchantKey(name);
    const cat = !genericText(k) && seen.get(k) || PLAID_DETAILED[t.detailed] || PLAID_CATEGORIES[t.category] || "Other";
    return cat === "Fees" && isAtmFee(name) ? "Cash" : cat;
  };
}
export {
  genericText,
  isAtmFee,
  makeCategorizer,
  merchantKey,
  ruleMatches
};
