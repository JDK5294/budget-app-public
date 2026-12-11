// An example of src/updates.js, with one of each kind of entry. Everything in it is made up.
// The ids it changes (visa, store-card, water, electric, checking) are the demo household's
// (examples/make-demo.mjs): use your own records' ids, which are in a backup file
// (More → Download a backup).
//
// Each entry is applied once, the next time the app starts after a deploy, then remembered.
// Never change or remove an entry that's been deployed: add a new one that corrects it.

export default [
  // A card that can't link: its new statement.
  {
    id: "2027-01-02-store-card-statement",
    debts: {
      "store-card": { balance: 1052.4, balanceAsOf: "2027-01-02", minimum: 40 }
    }
  },

  // A card's real interest rate, read off a statement (only then is aprSource "actual").
  // APRs are fractions: 0.2649 is 26.49%.
  {
    id: "2027-01-05-visa-apr",
    debts: { visa: { apr: 0.2649, aprSource: "actual" } }
  },

  // A bill that changes (marked "Amount is a guess"): the real amount, for that due date only.
  {
    id: "2027-01-03-water-bill",
    bills: { water: { billAmount: 96.18, billFor: "2027-01-10" } }
  },

  // A utility's real bill for a month of usage (the month it was used, not paid).
  {
    id: "2027-01-04-electric-december",
    utilities: { electric: { months: { "2026-12": { usage: 802, amount: 131.77, actual: true } } } }
  },

  // A bill the app doesn't have yet: new: true and all its fields.
  {
    id: "2027-01-06-new-gym",
    bills: {
      gym: { new: true, name: "Gym", amount: 25, category: "Personal care", everyMonths: 1, dueDays: [3], paidFrom: "checking", autopay: true }
    }
  },

  // A new debt. Its starting balance (for the paid-down bar) is set from this balance.
  {
    id: "2027-01-07-new-medical",
    debts: {
      "medical-plan": { new: true, name: "Medical payment plan", lender: "Example Health", type: "other", balance: 640, balanceAsOf: "2027-01-07", apr: 0, aprSource: "actual", payment: 50, minimum: 50, dueDay: 20, paidFrom: "checking" }
    }
  },

  // A to-do that's done. ifText: only if its text still starts with this (it may have been
  // reworded or removed since).
  {
    id: "2027-01-08-todo-done",
    notes: { n1: { done: true, ifText: "Call the internet company" } }
  },

  // A transaction on an account that isn't linked (negative is money out).
  {
    id: "2027-01-09-cash-purchase",
    tx: [{ date: "2027-01-09", account: "checking", description: "FARMERS MARKET", amount: -32.5, category: "Groceries and household" }]
  }
];
