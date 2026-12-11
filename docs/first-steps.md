# First steps: fill in your budget

Everything is entered in the app, under **More**. Each list has **+ Add**, and every record has an **Edit** button. Do these in order: later steps pick from what you entered earlier.

The examples below are a made-up household. Use your own numbers.

## 1. Accounts (More → Accounts)

Add your checking, savings and cash. Not cards or loans: those go under Debts.

| Name | Type | Last 4 | Balance | What it's for |
| --- | --- | --- | --- | --- |
| Everyday Checking | Checking | 1111 | 1,240.55 | Pay lands here. Bills and spending. |
| Savings | Savings | 2222 | 1,850.00 | Emergency fund. |

The last 4 digits are only there to tell accounts apart. Never enter a full account number anywhere.

If you'll link banks with Plaid, you can skip typing balances: link first ([bank-links.md](bank-links.md)), and the balances fill in by themselves.

## 2. Pay (More → Income & budget → + Add pay)

Add one record per paycheck: yours, a partner's, a side job.

- **Take-home per paycheck**: what lands in the bank, after taxes. Example: 1,580.
- **How often**: every week, every 2 weeks, twice a month or once a month.
- **Payday**: the weekday (weekly and every 2 weeks), or the day(s) of the month: `15` or `1, 15` or `15, last`.
- **One of the paydays**: for every 2 weeks, any one real payday, so the app knows which weeks.
- **Lands in**: the account it's deposited to.

Once real paychecks come in (bank links or added by hand), the plans use what actually arrives (the middle of the last 4), so one odd check barely moves anything. The amount you type only counts until then.

**Full pay (optional).** If your paychecks are sometimes short (unpaid days, a vacation fund taken out), fill in **Take-home of a full paycheck**. A Plan / Full pay switch appears at the top of Home: Full pay plans every paycheck ahead at the full amount, so you can see what that would mean. It's a separate plan; the regular Plan keeps following your real paychecks.

## 3. Spending money and the emergency fund (More → Income & budget)

- **Spending money per week**: groceries, gas, eating out, everything day to day. Example: 350.
- **Spending money starts over on**: payday (the usual) or a weekday.
- **Spending money is kept in**: the account you spend from.
- **Counts as spending money**: the categories that come out of it.
- **Emergency fund goal**: example 3,000. **Never let it dip below**: example 1,000. **Fill it at most this much per payday**: example 225. **Kept in**: Savings.
- **Extra buffer in the paycheck account**: a cushion left in checking. Example: 225.
- **Round transfers and extra payments to**: $10 keeps the numbers simple.

Each payday, the plan pays the bills due before the next payday, sets aside the week's spending money, fills the emergency fund (only up to the per-payday limit, except that one under its floor goes back to the floor first), and puts the rest on debt.

## 4. Debts (Debts → + Add a debt)

| Name | Lender | Type | Owed | APR | Rate from | Monthly | Minimum | Due day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Example Visa | Example Bank | Credit card | 3,420.18 | 24.99% | A statement | 135 | 95 | 18 |
| Store card | Example Retail Credit | Credit card | 1,180.00 | 27.74% | A statement | 60 | 40 | 7 |
| Car loan | Example Auto Finance | Loan | 9,850.00 | 6.9% | A statement | 285 | 285 | 25 |

- **Where the rate came from**: choose "A statement" only when you read it off a statement. "A guess" is fine until then.
- **Statement closes on day**: for a card that won't link, so the app knows when to ask you for the new balance.
- **Paid from** and **Autopay**: so the app knows the payment goes out on its own.
- **Deferred-interest promos**: a "no interest if paid in full by …" purchase. Enter the promo amount, the deadline and the back interest you'd owe. The plan makes sure it's paid off in time.
- **Pay off before**: leave empty to pay the highest interest rate first (the cheapest way out). Pick a debt here to put this one ahead of it.

The balance you enter when you add a debt is its starting point for the "paid down so far" bar.

## 5. Bills (More → Bills & subscriptions)

| Name | Amount | Category | How often | Due day | Next due | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Rent | 1,275 | Housing | Every month | 1 | | |
| Phone | 65 | Utilities | Every month | 12 | | Autopay |
| Water | 90 | Utilities | Every 3 months | 10 | next due date | "Amount is a guess" |
| Car insurance | 540 | Insurance | Twice a year | 5 | next due date | Autopay |
| Birthday presents | 175 | Occasions | Once a year | 14 | the date | "Occasion" |

- Pick a category, or add your own (like Housing) under More → Categories & rules first.
- Bills that aren't monthly need a **Next due date**. The app saves up for them on the paydays in the 30 days before, so they're never a surprise.
- **Amount is a guess**: the app asks you for the real amount about 10 days before it's due (To-do page and a notification).
- **Occasion**: a gift or event. Money is set aside ahead of it, and purchases you file under the **Occasions** category come out of that money, not the week's spending money.
- With bank links, bills follow what actually goes out: a new price, the real date, and anything already paid isn't planned again.

## 6. Subscriptions (More → Bills & subscriptions)

A list for deciding what to keep. Example: "Video streaming, $15.49 monthly, charged to Example Visa, Decision: Cancel". The **Decision** column (Keep, Cancel, Move, Downgraded, Cancelled, Gone) is just for you.

Charges that come out of a linked account every month but aren't on your list show up under **Found from your bank**, and the plans already count them. Tap **Add as a bill** or **Not a bill**.

## 7. Categories and rules (More → Categories & rules)

Transactions are filed automatically. A rule files anything whose description contains a word: `CORNER MARKET` → Groceries and household. Rules match where a word starts, so `mart` matches "MART #12" but not "SMARTPHONE PLAN". Editing one transaction's category by hand always wins.

## 8. To-do (More → To-do)

Your own reminders ("Call the internet company about a cheaper plan"), the "Rules I'm following" list, and anything the app needs from you before it's due (a bill that's a guess, a card's new statement).

## Next

- Link your banks: [bank-links.md](bank-links.md).
- Turn on notifications: [notifications.md](notifications.md).
- Learn the weekly routine: [using-the-app.md](using-the-app.md).
