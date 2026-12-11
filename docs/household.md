# Sharing with your household

Up to 4 people can share a budget. Each person signs in with their own passkey. Nobody shares a password.

## Invite someone

1. More → Household → type their name (optional) → **Invite**.
2. **Copy link** or **Share…** and send it in a text. The link works once, for a limited time.
3. They open it on their phone, enter their name and set up Face ID (or their screen lock).

**Cancel** an invite you no longer need. **Remove** takes someone out of the household.

## Your own devices

More → Household → **Link another device** makes a one-time link for your own tablet or computer. Open it there and set up a passkey on that device. **Remove** a device you no longer use; **Sign out on this device** signs this one out.

## Who sees what

Once someone else has joined, everything has an owner: one person, or **Joint**. Open any account, debt, bill or subscription → **Edit** → **Who sees it**:

- **Everyone in the household**: shared.
- **Everyone sees the balance; only I see transactions** (accounts and debts): the others see its balance, but not its transactions or notes.
- **Only me**: the others don't see it at all, and it's left out of their totals and plans.

Pay is always shared: the plans need it.

On the Spending page, tap a transaction to hide it from the others: **Show "Private" and the amount**, or **Hide it completely**.

This is enforced on the server, so a hidden record never reaches the other person's phone.

## Pooled or separate money

More → Income & budget → **Money**:

- **Pooled**: all pay covers everything, one plan for the household.
- **Separate**: each person covers their own bills and debts, and joint ones are split **evenly** or **by how much each of you makes**.

Each person checks off their own payday steps and picks their own notifications.

## Locked out?

- Lost your phone: sign in on another device you linked, or ask someone in the household for a new invite.
- The person who set up the budget can always get back in: on the sign-in screen, tap **Locked out? Use the setup code** and enter the `SETUP_CODE` secret. Forgot that too? Set a new one with `npx wrangler secret put SETUP_CODE` and use it.
