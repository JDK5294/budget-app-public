// Balances entered from statements or screenshots, for cards and loans that can't link to a bank.
// Each entry is applied once, the first time the app starts after it's deployed (see applyUpdates in
// api.js). Add new entries at the end and never change one that has already been deployed: a
// correction is a new entry. Most people won't need this: everything can be edited in the app.
//
//   { id: 'unique-name',
//     debts: { <debt id>: { balance, balanceAsOf, ...any other debt field } },
//     accounts: { <account id>: { balance, asOf } } }
//
// examples/updates.example.js has one of every kind of entry.
export default [];
