# Examples

Everything in this folder is made up.

## A demo household: `make-demo.mjs`

Try the app on your computer with a pretend household before you put your own numbers in:

```sh
npm install
node examples/make-demo.mjs          # writes public/data/, with dates around today
npx wrangler dev --var DEV_AUTH:1    # starts the app with an empty local database
```

Open http://localhost:8787. On its first start, the empty database imports `public/data/`, and `DEV_AUTH` signs you in without a passkey (on localhost only).

The demo household:

- One paycheck, $1,580 every Friday, into Everyday Checking (··1111). Savings (··2222) holds the emergency fund.
- $350 a week spending money. Emergency fund: $3,000 goal, never below $1,000, at most $225 per payday.
- Three debts: Rewards Visa (24.99%), a Store card with a deferred-interest promo (27.74%), and a Car loan (6.9%).
- Bills: rent, phone, internet, electric (from usage), water every 3 months, car insurance twice a year, and a birthday as an occasion.
- Eight weeks of transactions and twelve weeks of history for the charts.

When you're done:

```sh
rm -r public/data .wrangler
```

**Never deploy with `public/data/` in place.** A new install imports it on its first start, and you'd be budgeting for a household that doesn't exist. `.gitignore` keeps it out of git.

You can also copy the files' layout to prepare your own household (see "Start from your own files" in [docs/setup.md](../docs/setup.md)).

## Changing data from code: `updates.example.js`

An example of `src/updates.js` with one of each kind of entry: a card's new statement, a real APR, a bill's real amount, a utility month, a new bill, a new debt, a finished to-do and a transaction. See "Change data with a deploy" in [docs/maintenance.md](../docs/maintenance.md).

To try it with the demo, copy it over `src/updates.js` before starting `wrangler dev`, and put the original back afterwards (`git checkout src/updates.js`).
