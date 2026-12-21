# Proposal

## Why

Hack a Track shows how much a project is used but not whether it earns anything. Owners want sales next to their traffic, and Hack Club wants a leaderboard of who is bringing in the most money. A public ranking by money only means something if members cannot type in their own numbers, so the figures behind it have to come from the payment processor.

## What Changes

Two kinds of revenue, kept apart by how far they can be trusted:

- **Reported sales**: an owner sends a sale (amount, currency) to the existing ingestion endpoint with the project's write key. Reported sales appear on that project's dashboard, labelled as self-reported. They never count toward the leaderboard.
- **Verified revenue**: an owner creates a read-only restricted API key in their own Stripe account and pastes it into project settings. Hack a Track reads payments, refunds, and disputes from Stripe with that key on a schedule. Verified revenue appears on the project dashboard and feeds the leaderboard.
- Accept only restricted keys (`rk_live_...`), never a full secret key, and check on saving that the key can read payments.
- Store the key encrypted, never show it again after saving, and never log it.
- Store the minimum from Stripe: payment ID, amounts, currency, and time. No customer details, card details, or descriptions.
- On connecting, read the last 30 days of payments so the figures do not start at zero.
- Convert verified revenue to US dollars at the rate on the day of the payment.
- Add a revenue board to the public leaderboard: net verified revenue over the last 30 days across a member's projects. Members are listed only if they opt in, and only while their figures are fresh.
- Let an owner disconnect Stripe, which deletes the stored key and that project's verified revenue. A key that stops working at Stripe is shown to the owner as needing replacement.
- Expose revenue through MCP, and through the REST API once `add-rest-api` has landed.

Decided with the owner: verified revenue comes from a read-only restricted key the member pastes in, the way TrustMRR does it, instead of a Hack Club Stripe platform with Connect. This removes the platform account, the authorization flow, and the webhook endpoint. The accepted cost is that Hack a Track stores a credential for each connected account; it is read-only and encrypted.

Assumed, and cheap to change: reported sales use the public write key (so they are forgeable, which is why they stay off the leaderboard); a Stripe account attaches to one project, not to a member; the revenue board is opt-in and off by default; the leaderboard shows whole US dollars; figures refresh hourly.

Out of scope: HCB or any processor other than Stripe as a verified source, taking payments or moving money, revenue per customer or per product, and tools for moderating suspicious revenue.

## Capabilities

### New Capabilities

- `revenue`: reporting sales, connecting and disconnecting Stripe, recording verified revenue, and showing both on a project's dashboard.

### Modified Capabilities

- `leaderboard`: adds an opt-in revenue board. Defined by the unarchived `add-analytics-platform` change, which must be archived first; the delta only adds requirements.

## Impact

- **External setup**: none for Hack Club. Each member creates their own key in their own Stripe account.
- **Unconfirmed**: the address of Stripe's key-creation page with permissions already selected, which permissions the key needs, and how Stripe answers a request the key is not permitted to make. The first task group confirms these with a test-mode key before the connection code relies on them. Everything else is built against a stubbed Stripe.
- **Data**: new tables for reported sales, Stripe connections (holding the encrypted key), verified payments, and daily exchange rates; one new column on `users` for the leaderboard opt-in.
- **Code**: `src/routes/ingest.ts`, `src/revenue.ts`, new `src/stripe/` (key encryption, Stripe reads, sync), `src/leaderboard.ts`, `src/routes/web.tsx` and `src/views/pages.tsx` (project settings, leaderboard), `src/views/dashboard.tsx`, `src/routes/mcp.ts`, `src/projects.ts` (deletion), the daily job, and a new hourly job.
- **Configuration**: one setting, the key that encrypts stored Stripe keys. With it unset, Stripe features are hidden and reported sales still work.
- **Dependencies**: none added; Stripe is read with plain HTTPS requests. A daily fetch of the European Central Bank's public reference rates.
- **Privacy**: a revenue figure beside a first name is more sensitive than a visit count, hence opt-in. A stored key is a credential for the member's account: a leak of the database together with the encryption setting would let someone read whatever the key permits, so the key is limited to the fewest permissions that work and members are told how to delete it at Stripe.
- **Audience**: Stripe requires account holders to be adults or to have a guardian involved, so many members will not be able to connect an account. The board will under-represent them.
