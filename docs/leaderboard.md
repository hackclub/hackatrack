# Leaderboard

Hack a Track has a public leaderboard at `/leaderboard`. Anyone can open it without signing in, and the top of each board is also shown on the home page.

## What it shows

Four boards, each covering the last 30 days:

- **Most page visits**
- **Most visitors**: visitors are counted per project and added up, because a visitor ID only means something within one site.
- **Best engagement**: page visits per session. A member needs at least 20 sessions in the period to qualify.
- **Most revenue**: net revenue verified by Stripe, in whole US dollars. Only members who have chosen to appear are listed. See below.

Each row is a member, not a project. A member's numbers are the totals across every project they own, including projects that are not shared with the Hack Club team.

A row contains a place, a number, and a first name. Nothing else is published:

- Project names are never shown.
- The sites and pages being tracked are never shown.
- Last names, email addresses and Slack IDs are never shown.

## Anonymous mode

A signed-in member can turn on **Anonymous mode** at the bottom of the leaderboard page. Their place and numbers stay on the boards, but their name is replaced with "Anonymous". It takes effect at once and can be turned off again.

Anonymous mode is off by default.

## The revenue board

The revenue board ranks members by what their projects earned in the last 30 days, as read from Stripe. It exists only where verified revenue is configured; see [stripe.md](stripe.md).

How a member's figure is computed:

- Every successful payment made in the last 30 days on a Stripe account connected to one of their projects, minus refunds and minus money withdrawn for disputes that have not been won.
- Converted to US dollars at the exchange rate on the day of each payment. A payment in a currency with no known rate is left out.
- Added up across all of the member's projects and rounded to whole dollars. A member whose figure rounds to zero or less is not listed.
- A project counts only if Stripe was read for it in the last 24 hours. If the key stops working, the project drops off the board until a new key is added.

Sales a project reports about itself never count, whatever their size.

**It is opt-in.** A member appears only after ticking **Show my revenue on the leaderboard** at the bottom of the leaderboard page, which is offered to members who have connected Stripe to a project. It is off by default and can be turned off again; either change shows on the next page load. Anonymous mode applies here as on the other boards.

A row shows a place, a dollar figure, and a first name or "Anonymous". No project, product, customer, Stripe account or individual payment is shown.

Known limits:

- A member can pay themselves, or connect a Stripe account for a business that has nothing to do with the project. Neither is detected. Stripe's fees make the first cost real money, and an account can be connected to one project only.
- Stripe requires an account holder to be an adult or to have a guardian involved, so many members cannot connect one. The board under-represents them.

## Freshness

The totals are recomputed at most every five minutes, so a new page visit can take that long to appear. Names and anonymous mode are read fresh on every page load. Turning the revenue board on or off for yourself takes effect at once.
