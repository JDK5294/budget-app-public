# Set up your own copy

This puts the app on your own Cloudflare account. The free plan is enough. It takes about 15 minutes.

## What you need

- A free [Cloudflare account](https://dash.cloudflare.com/sign-up).
- [Node.js](https://nodejs.org) 22 or newer on your computer.
- A phone or computer with a passkey (Face ID, Touch ID, Windows Hello or a screen lock).
- Optional: a [Plaid](https://plaid.com) account to link banks. See [bank-links.md](bank-links.md).

## 1. Get the code

Download this repository (Code → Download ZIP, or `git clone`), open a terminal in its folder and run:

```sh
npm install
npx wrangler login      # opens a browser to sign in to Cloudflare
```

## 2. Choose a setup code

The setup code is a password you choose: 12 or more characters. You use it once to create your account, and again only if you lose every device you sign in with. Keep it in your password manager.

```sh
npx wrangler secret put SETUP_CODE
```

Wrangler asks you to type it. It's stored as a Cloudflare secret, never in a file.

> On the very first `secret put`, Wrangler may offer to create the Worker. Say yes.

## 3. Deploy

```sh
npm run deploy
```

The first deploy creates the database (`budget`) and the storage for notifications. At the end, Wrangler prints the address, something like `https://budget-app.your-name.workers.dev`.

## 4. Create your account

1. Open the address on your phone.
2. Enter your name and the setup code, and create a passkey.
3. Install it: in Safari, Share → Add to Home Screen. On Android, Chrome's menu → Add to Home screen.

You're signed in. The app is empty: [first-steps.md](first-steps.md) walks through filling it in.

## Optional: your own domain

If a domain is on your Cloudflare account, you can use it instead of `workers.dev`. In `wrangler.toml`, uncomment these lines and put in your address:

```toml
routes = [{ pattern = "budget.example.com", custom_domain = true }]
workers_dev = false
preview_urls = false
```

Then run `npm run deploy` again. Cloudflare creates the DNS record. Passkeys belong to an address, so set the domain up before you invite anyone. If you move later, everyone signs in once more with the setup code or a new invite.

## Optional: a Cloudflare Access login in front

The app has its own sign-in (passkeys), so this isn't needed. If you already use Cloudflare Zero Trust and want its login screen in front as well, add the Access application, then set these in `wrangler.toml` under `[vars]`:

```toml
ACCESS_TEAM_DOMAIN = "your-team.cloudflareaccess.com"
ACCESS_AUD = "the Access application's audience tag"
```

## Settings reference

| Name | Where | What it does |
| --- | --- | --- |
| `SETUP_CODE` | secret | Creates the first account. Later, recovers the owner's access. 12+ characters. |
| `PLAID_CLIENT_ID`, `PLAID_SECRET` | secrets | Your Plaid keys, for bank links. |
| `PLAID_ENV` | `wrangler.toml` | `sandbox` (Plaid's test banks) or `production`. |
| `PLAID_REDIRECT_URI` | `wrangler.toml` | Your app's address, for banks that sign you in on their own site. |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | `wrangler.toml` | Only with a Cloudflare Access login in front. |
| `PUBLIC_URL` | `wrangler.toml` | Only if the app is reached through a proxy that changes the address. |

Set a secret with `npx wrangler secret put NAME`, or in the dashboard: Workers & Pages → budget-app → Settings → Variables and Secrets. Never write a secret into a file in this repository.

## Start from your own files (optional)

You can type everything into the app (the usual way). If you'd rather prepare it on your computer, the app imports a set of files on its very first start, while its database is still empty:

```
public/data/profile.json        pay, accounts, spending money, emergency fund
public/data/debts.json
public/data/bills.json
public/data/subscriptions.json
public/data/utilities.json
public/data/transactions.csv    date,account,description,amount,category
public/data/history.csv         date,debt,cash
```

`node examples/make-demo.mjs` writes a made-up set: copy its layout and change the values. All seven files must be there. Deploy, open the app once, then delete `public/data/` and deploy again. The app never serves these files to the web, and `.gitignore` keeps them out of git, but they're your finances: don't leave them lying around.
