# Link banks and cards (Plaid)

Linking is optional. Without it, you add balances and transactions by hand. With it, balances, transactions, and card APRs, minimums and due dates update by themselves.

Links go through [Plaid](https://plaid.com), using **your own** Plaid account and keys. The app only reads: it can't move money. US banks only.

## 1. Get Plaid keys

1. Sign up at the [Plaid dashboard](https://dashboard.plaid.com).
2. Under Developers → Keys, copy your **client ID** and the **secret** for the environment you'll use.
   - **Sandbox**: fake test banks, available right away. Good for trying it out.
   - **Production**: your real banks. Plaid asks you to apply first, and its free tier limits how many banks you can link.
3. The app asks Plaid for **Transactions**, and **Liabilities** (card and loan details) where the bank has it. Make sure your Plaid account has those products.

## 2. Give the keys to the app

```sh
npx wrangler secret put PLAID_CLIENT_ID
npx wrangler secret put PLAID_SECRET
```

In `wrangler.toml`, set which Plaid environment the keys are for:

```toml
[vars]
PLAID_ENV = "sandbox"       # or "production"
```

Some banks (often the big ones) sign you in on their own website and then send you back. For those, Plaid needs your app's address:

```toml
PLAID_REDIRECT_URI = "https://budget.example.com/"
```

Add the exact same address in the Plaid dashboard under Developers → API → Allowed redirect URIs. Then deploy:

```sh
npm run deploy
```

## 3. Link

1. Add the accounts and debts in the app first ([first-steps.md](first-steps.md)), so you have something to link them to.
2. Open More → Linked cards & banks → **+ Link an account**. Use Safari rather than the Home Screen app: banks that sign you in on their own site come back to Safari.
3. In Sandbox, pick any bank and sign in with Plaid's test login, `user_good` / `pass_good`.
4. Each account the bank shares shows up with a **This is** menu. Pick the account or debt it is (example: the bank's "CREDIT CARD ··4321" is your "Example Visa").

The first pull can take a minute. After that, the app checks every 15 minutes and whenever you open it. Each bank sends Plaid what's new a few times a day, so a purchase can take hours to show up.

## What a link changes

- The balance, and for cards and loans the APR, minimum and due date, come from the bank. Don't edit them by hand; the next check would overwrite them.
- Bills and debt payments follow what actually went out: one that's paid isn't planned again, and a new price is picked up.
- Money moved between your own accounts is recognized as a transfer, not spending.
- Monthly charges that aren't on your bill list yet are found and planned for you.
- Home warns you when a bank stops sending updates or needs you to sign in again (**Fix login**).

## Cards that can't link

Some store cards and smaller lenders aren't on Plaid. Keep those up to date by hand:

- Fill in **Statement closes on day** on the debt. When a new statement is out, the app asks for the new balance and minimum (To-do page, Home and a notification).
- Payments you make to it from a linked checking account still come off its balance automatically.
- Tap **Update balance** on the Debts page whenever you look at the card's statement.

## Removing a link

More → Linked cards & banks → **Remove this link**. The accounts and their history stay in the app; they just stop updating.

## Keys and privacy

- Keys only ever go in Cloudflare secrets. Never in `wrangler.toml` or any other file.
- Bank logins (Plaid's access tokens) stay in your database and aren't in the app's backup file.
- Long numbers in bank text (6 or more digits, like an account number in a transfer's description) are cut to the last 4 as they come in.
