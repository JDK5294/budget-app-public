# Keeping it running

## Update to a newer version

Your data is in your Cloudflare database, not in these files, so replacing the code never touches it.

```sh
git pull                # or download the new ZIP over your folder (keep your wrangler.toml changes)
npm install
npm run deploy
```

The app upgrades its own database the first time it starts after a deploy.

## Back up

More → **Download a backup** saves everything as one JSON file (bank logins aren't included). Do it now and then, and keep the file somewhere private.

For a full copy of the database itself:

```sh
npx wrangler d1 export budget --remote --output budget-backup.sql
```

## Change data with a deploy (optional)

Normally you change things in the app. `src/updates.js` lets you change them from code instead, which is handy if a script or an assistant prepares updates for you (from a statement screenshot, say). Each entry is applied once, the next time the app starts after the deploy, and never again.

See [`examples/updates.example.js`](../examples/updates.example.js) for every kind of entry. The rules:

- Every entry needs a unique `id`. Never change or delete an entry once it's deployed: add a new one that corrects it.
- Only real numbers from a statement or bill. Don't guess balances.
- Don't use it for linked accounts and cards: the next bank check overwrites them.

## Try changes on your computer

```sh
npx wrangler dev --var DEV_AUTH:1
```

Opens the app at `http://localhost:8787` with a local, empty database. `DEV_AUTH` signs you in without a passkey, and only works on `localhost`, so it can't open your real site. For a made-up household to click around in, see [`examples/`](../examples/).

The local database lives in `.wrangler/`. Delete that folder to start over.

## Change the code

Run the checks before every commit or deploy of a code change (Node.js 22.13 or newer):

```sh
npm run check
```

It runs the whole server against an in-memory database, with banks and passkeys faked, and the budget math on made-up households, and prints `all checks passed` or the first thing that broke. [`CLAUDE.md`](../CLAUDE.md) explains how the code is laid out and the rules for changing it; it's written for Claude, but it's a good map for anyone.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| "Almost ready: add a secret named SETUP_CODE" | Run `npx wrangler secret put SETUP_CODE` (12+ characters) and reload. |
| "That setup code isn't right" | Check for typos. After several wrong tries, wait an hour. Or set a new code with `npx wrangler secret put SETUP_CODE`. |
| Locked out of every device | On the sign-in screen, **Locked out? Use the setup code**. |
| "Plaid keys are not set" | Add `PLAID_CLIENT_ID` and `PLAID_SECRET` as secrets and deploy again. |
| A bank says it can't send you back, or the link fails after signing in | Set `PLAID_REDIRECT_URI` to your app's address, list it in Plaid's dashboard, and link from Safari rather than the Home Screen app. |
| A bank shows **Fix login** | Tap it and sign in to the bank again. Banks ask for this every so often. |
| "hasn't sent anything new" on Home | The bank hasn't sent Plaid anything for a while. Usually it catches up on its own; if it lasts days, try **Fix login** or remove and re-link it. |
| No notifications on iPhone | Open the app from the Home Screen icon, not Safari, and turn them on there. Check Settings → Notifications → Budget. |
| Numbers look off after a big change | Check Paydays: are past steps checked off? Are the balances (More → Accounts, Debts) current? |
| Deploy fails with a Node error | Update Node.js to version 22 or newer. |

Logs: `npx wrangler tail` shows the live app's errors as they happen.
