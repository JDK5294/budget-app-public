# Notes for Claude

A self-hosted budget and debt-payoff app. Each household runs its own copy on its own Cloudflare account (Workers, D1, KV), with its own Plaid keys if it links banks. The goal is an app that runs without anyone editing code: everything is editable in the app itself. How to set it up and use it is in `docs/`; this file is about changing the code.

## Rules

- `npm run check` must pass before every commit (Node 22.13 or newer). It runs `scripts/check.mjs`. If you change behavior on purpose, update the checks that cover it and say so in the commit message. Never delete or weaken a check just to get it passing.
- No real personal data anywhere in the repo, commit messages or pull requests: no names, addresses, account or routing numbers, logins, or real balances and transactions. Test data and examples are made up. Account numbers are the last 4 digits at most.
- Secrets (`SETUP_CODE`, `PLAID_CLIENT_ID`, `PLAID_SECRET`) live in Cloudflare (`npx wrangler secret put`), never in the repo or `wrangler.toml`.
- Household privacy is enforced on the server, never only in the page. Anything new that returns data (an export, a notification, a bank link) goes through the same rules as `readAll` in `src/api.js`.
- Schema changes to existing tables go in `MIGRATIONS` in `src/db.js`. Changes to data that's already stored go in `upgradeData`, each step running once. Installs already have data, so never assume a fresh database.
- `aprSource` is `actual` only when the rate came from a statement or the bank. Otherwise it's an estimate.
- A debt's `start` ({ balance, date }) is set when the debt is created and never edited. It's the baseline for the paid-down bar.
- The code has no comments; the names carry the meaning. To see what a function is meant to do, read its checks in `scripts/check.mjs` (each `section(...)` names what it covers).

## Layout

Server (host-independent, except `worker.js`):

- `src/worker.js`: the Cloudflare entry point. It passes an optional Cloudflare Access login along, then hands every request to `api.js`.
- `src/api.js`: every `/api/` route, and the 15-minute timer (notifications, bank syncs). `readAll` returns only what the person asking may see. `loadPlanData` builds the data a person's plans run on. `applyUpdates` applies `src/updates.js`.
- `src/auth.js`: household members, passkey sign-in, sessions and invites. `src/webauthn.js`: the passkey checks, with WebCrypto only.
- `src/access.js`: who sees what (owner, `private`, hidden transactions).
- `src/db.js`: schema, `MIGRATIONS`, `upgradeData`, the D1 and SQLite adapters, the one-time seed import (`importOnce`), history snapshots (`snapshot`), and `maskNumbers` (bank text never keeps more than the last 4 digits of a long number).
- `src/plaid.js`: bank links. `syncIfDue` runs at most one sync at a time. `dayItHappened` picks the date a transaction really happened.
- `src/categorize.js`: transaction categories. Hand edits win, then the household's rules (matched where a word starts: `ruleMatches`), then what that merchant was filed under before, then Plaid's category.
- `src/push.js`: Web Push.
- `src/updates.js`: data changes shipped with a deploy (see below).

Page (plain ES modules, no build step):

- `public/app.js`: every page. `public/lib/signin.js`: the sign-in, setup and invite screens.
- `public/lib/plan.js`: all the budget math. The server imports it too, so the page and the notifications always agree.
- `public/lib/schema.js`: record fields. It drives both server validation and the edit forms (`public/lib/forms.js`).
- `public/lib/charts.js`: the charts (`rangeChart`, `chartWindow`).

## Data model

- Records are `account`, `debt`, `bill`, `sub`, `note` and `income` documents, plus transactions in `tx`. Each has an owner (a member id, or `joint`) and `private`: 0 shared, 1 only the owner sees it, 2 others see the balance but not its transactions or notes. Income records are always shared. A transaction can be hidden by whoever hid it.
- New record ids are the name plus a random part, unique across accounts and debts together (transactions point at either). An id must never reveal, or collide with, a record someone can't see.
- A record is linked to a bank when its `link` holds a Plaid account id. Syncs write balances (and a card's APR, minimum and due date) onto linked records, and transactions into `tx`. Linked records are never edited by hand or by `updates.js`: the next sync would overwrite them.
- Per-person state lives in the `kv` table: checked-off payday steps (`checks:<member>`), which plan a person follows (`follow:<member>`), and the notification schedule (`schedule:<member>`).

## How the budget math works

Everything goes through `assemble` in `plan.js`, which turns stored records into what the plans use. It works things out from the bank data in this order, so nobody has to type it:

1. `withOwnTransfers`: money moved between the household's own accounts is a transfer, whatever the bank called it.
2. `withActualPay`: the amount the plans use for each paycheck follows the real deposits (the middle of the last 4), and when it arrives follows how early the last few came. The amount typed in only counts until a deposit comes in.
3. `withActualBills`: bills and debt payments follow what actually went out. A bill already paid isn't planned again, a bill's amount becomes what it last cost, utilities follow their real bills, and payments from linked accounts come off debts that can't link.
4. `withMoneySent`: a "transfer" that didn't go to another of the household's accounts is money sent to someone, and counts as spending.
5. `withDoneSteps`: payday steps a person checked off count in the balances right away, until the bank shows them.

Then the plans:

- `paydayPlan` is the core. For each payday it pays the bills due before the next one, sets aside for bills that come every few months, gives the week's spending money, fills the emergency fund (up to `maxPerPayday`, back to its floor first), and puts the rest on debt as extra payments, highest APR first (`payoffOrder`; `payBefore` overrides it). Transfers move money to the accounts the bills are paid from.
- `planAhead` runs the payday plan forward to get the debt-free date, each debt's payoff date and its interest. Every date the app shows comes from it, so the pages agree.
- `spendingWeek` is the current week of spending money, from when its paycheck came in to the next one. What a week doesn't spend goes to debt with the next payday.
- `cashOutlook` gives the running balances (Home's next 14 days, Cash flow). `cashEvents` is the bills-only list the payday plan is built on.
- `toUpdate` and `updateReminder` ask for a bill's real amount, or a non-linked card's new statement, before it's due. Notifications only ever ask for something ahead of time; nothing nags after the fact.
- `planFor(data, member)` picks whose money a plan covers: everyone's when `settings.money` is `pooled`, or one person's records plus their share of joint ones (`personData`) when it's `separate`.
- Full pay is an optional second plan (`fullPayData`): every paycheck at its full take-home (`fullAmount`) plus a vacation fund paid back monthly (`vacation`). Each person picks which plan the whole app follows. The regular plan is identical with or without these fields.
- Bills marked `occasion: true` (birthdays, holidays) are saved up for, and purchases filed under the `Occasions` category come out of that set-aside, not the weekly spending money.

Behavior worth keeping when you change the math:

- A paycheck is counted once. One that comes in early stays on its payday's plan, and the cash before it leaves the deposit out.
- A payday's plan stays up until its steps are all checked off, even after its paycheck is in.
- The debt chart moves only with what's owed: a purchase on a card raises it, spending from checking never does.

## Changing data with `src/updates.js`

For debts and accounts that can't link to a bank, someone (or an assistant, from a statement screenshot) can add an entry at the end of `src/updates.js` and deploy. `applyUpdates` applies each entry once, the first time the app starts after the deploy. `examples/updates.example.js` has one of every kind (debts, accounts, utilities, bills, notes, incomes, transactions, new records).

- Every entry has a unique `id`. Never change or remove an entry that's been deployed: add a new one that corrects it.
- Only real numbers, read from a statement or bill, with the date it shows. Never estimate or guess a balance.
- Not for linked records: the next sync overwrites them.
- Don't edit other files to change data. Data lives in the database, not the repo.

## Seed data, demo and tests

- `public/data/` (gitignored) can seed an empty database once, on its first run (`importOnce`). Real installs usually start empty and are filled in the app.
- `examples/make-demo.mjs` writes a made-up household into `public/data/` to try the app locally (`npx wrangler dev --var DEV_AUTH:1`). Its `demoFiles(date)` is what the checks import, as of 2026-10-30.
- `scripts/check.mjs` runs the server against an in-memory SQLite database: the import, every route, validation, Plaid faked, passkeys with a fake authenticator, invites, privacy, and the budget math on small households built inline. A failure prints the section it was in. Add a check with every change in behavior, in the section it belongs to, using made-up names and amounts.
