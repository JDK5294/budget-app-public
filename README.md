# Budget

A self-hosted budget and debt-payoff app that runs on your own free Cloudflare account. It plans every paycheck (bills, spending money, an emergency fund and extra payments on your debts), tracks spending, and can link your banks and cards through your own Plaid account.

Your data lives only in your own Cloudflare database. Nothing is sent anywhere else.

## What it does

- **Home:** spending money left this week, what's due next and this payday's to-do list.
- **Paydays:** where each paycheck goes, with transfers and extra debt payments you check off as you do them.
- **Cash flow:** every paycheck, bill and payment for the next 90 days, with a running balance.
- **Debts:** balances, APRs, a payoff order (highest APR first) and when each debt is gone.
- **Spending:** weekly spending against your budget, by category.
- **Household:** invite a partner. Each person signs in with their own passkey (Face ID or Touch ID) and chooses what the other can see.

Everything is entered and edited in the app. Nothing needs editing in the code.

## Guides

- [Set up your own copy](docs/setup.md)
- [First steps: fill in your budget](docs/first-steps.md)
- [Link banks and cards](docs/bank-links.md)
- [Using it week to week](docs/using-the-app.md)
- [Sharing with your household](docs/household.md)
- [Notifications](docs/notifications.md)
- [Keeping it running](docs/maintenance.md): updates, backups, troubleshooting, changing the code (`npm run check`, [CLAUDE.md](CLAUDE.md))
- [Examples](examples/): a made-up household to try it with, and example data updates

## Set it up

You need a free [Cloudflare](https://dash.cloudflare.com/sign-up) account and [Node.js](https://nodejs.org) 22 or newer.

1. Download this repository, then in its folder run:
   ```
   npm install
   npx wrangler login
   ```
2. Pick a setup code (12 or more characters) and save it as a secret. It lets you create your account the first time, and recovers your access if you lose your devices:
   ```
   npx wrangler secret put SETUP_CODE
   ```
3. Deploy:
   ```
   npm run deploy
   ```
   Wrangler prints the app's address. To use your own domain instead, see the comments at the top of `wrangler.toml`.
4. Open the address on your phone, enter the setup code and create your passkey. In Safari, use Share → Add to Home Screen to install the app.
5. Under More, add your pay, accounts, bills and debts. [First steps](docs/first-steps.md) walks through it.

## Bank links (optional)

Bank links go through [Plaid](https://plaid.com), using your own Plaid account.

1. Create a Plaid account and copy your client ID and secret.
2. Save them as secrets:
   ```
   npx wrangler secret put PLAID_CLIENT_ID
   npx wrangler secret put PLAID_SECRET
   ```
3. In `wrangler.toml`, set `PLAID_ENV` to `"production"` once Plaid approves your account (`"sandbox"` uses Plaid's test banks).
4. Some banks require a redirect address: set `PLAID_REDIRECT_URI` to your app's address and add the same address in Plaid's dashboard.
5. Deploy again.

Linked accounts refresh every 15 minutes and whenever the app is opened. More in [docs/bank-links.md](docs/bank-links.md).

## Notes

- Dates and notification times are in US Eastern time.
- Keys and secrets are only ever stored as Cloudflare secrets. Never put them in a file in this repository.
- To try it on your computer, run `npx wrangler dev --var DEV_AUTH:1`. On localhost, that signs you in without a passkey. `node examples/make-demo.mjs` first gives you a made-up household to look at.
