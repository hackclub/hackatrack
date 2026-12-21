# Design

## Context

Motivation and scope are in `proposal.md`; required behavior is in `specs/`.

Observed in the code:

- `src/routes/ingest.ts` accepts `pageview` and `custom` events with a public write key, validated by zod, rate limited per IP. A visitor ID is required on every event.
- `src/projects.ts` separates `resolveProject` (read: owner, or admin when shared) from `resolveOwnedProject` (change: owner only). `deleteProject` removes events and the project in one transaction.
- `src/leaderboard.ts::computeTotals` produces per-member totals over 30 days, cached for five minutes by `LeaderboardCache`; `buildBoards` turns totals into ranked rows carrying only a rank, a number, and a first name. Boards are driven by a `METRICS` map.
- `src/routes/web.tsx` applies `requireSession`, which rejects state-changing requests whose `Origin` is not the app's own.
- A daily job already drops expired event partitions.

Not established, and resolved by task group 1 with a test-mode key: the address of Stripe's key-creation page with permissions preselected (TrustMRR links to one; Stripe does not document it); the exact permissions needed to list charges and disputes and to read the account's own ID; and whether Stripe refuses an unpermitted request before or after checking its parameters.

## Goals / Non-Goals

**Goals:**

- A leaderboard figure that a member cannot fabricate: it is derived only from data Hack a Track itself read from Stripe.
- Hold as little of a member's Stripe data as the figure needs, and a credential that can only read.
- Reported sales and verified revenue never mix in storage or on screen.
- The service runs normally with Stripe unconfigured.

**Non-Goals:**

- Detecting self-dealing (a member paying themselves) or revenue unrelated to the project.
- Subscriptions, products, customers, payouts, or fees as separate figures.
- Per-project splitting of one Stripe account's revenue.
- Real-time figures. Revenue is as fresh as the last sync.

## Decisions

### 1. The member supplies a read-only key and Hack a Track does the reading

```
owner pastes rk_live_... --> validate --> store encrypted
hourly job --> GET api.stripe.com (charges, disputes) with the key --> upsert payments
```

Members cannot forge revenue because nothing they send is trusted as a figure: the only thing they supply is a key, and every amount is read from Stripe over TLS by our own request.

Alternative considered and previously chosen: a Hack Club Stripe platform with read-only Connect authorization and signed notifications. It stores no credential and updates in real time, but it needs a platform account, an authorization flow, and a public webhook endpoint, and it was never confirmed that Stripe still offers read-only authorization to a new platform. Replaced at the owner's decision.

Alternative considered: a webhook the member configures in their own Stripe dashboard with the signing secret pasted into Hack a Track. Rejected: the member knows that secret and can sign any payload.

### 2. Accepting a key

```
POST /projects/:id/stripe/connect   resolveOwnedProject; body: key
  -> must start with rk_live_                       (sk_ and pk_ refused, rk_test_ refused)
  -> ask whether it can create charges              (it can -> refused, nothing stored)
  -> list one charge with it                        (refused by Stripe -> "this key cannot read payments")
  -> read the account ID if the key permits it      (optional; see decision 3)
  -> encrypt and store; start the first sync
POST /projects/:id/stripe/disconnect   resolveOwnedProject; delete connection and payments
POST /projects/:id/stripe/sync         resolveOwnedProject; re-import now
```

The prefix check guarantees that a key is not a full secret key. Hack a Track cannot ask Stripe for everything a restricted key is allowed to do, so connecting also sends one request to create a charge with nothing in it. Task group 1 confirmed that Stripe refuses this with a permission error (403) for a read-only key before it looks at the request, where a key with the permission would get the missing-parameter error (400). A key that is not refused is not stored. The request creates nothing either way. Only creating charges is tested: an empty request to some other endpoints, such as creating a customer, would succeed, so they are never probed, and for those "read-only" rests on the member leaving the link's permissions alone.

A full secret key pasted by mistake is refused before any request is made with it, and the refusal tells the owner to delete that key at Stripe, since it has now been typed into a web form.

The settings page links to Stripe's key-creation page with the name and permissions filled in, with three steps beside it: create the key, do not change the permissions, do not delete it. If task group 1 cannot establish a working prefilled address, the page lists the permissions to tick instead.

### 3. Storing the key

```
stripe_connections   project_id (pk, fk), key_ciphertext, key_last4,
                     stripe_account_id (nullable, unique),
                     connected_by, connected_at,
                     last_synced_at (nullable), sync_error (nullable)
```

The key is encrypted with AES-256-GCM under a 32-byte key from configuration, with a fresh random nonce per value and the project ID as associated data, so a ciphertext copied to another project's row does not decrypt. `key_last4` lets the settings page show which key is stored without decrypting it. The plaintext key exists only inside the function that makes a Stripe request; it is never logged, returned to a browser, or included in an error.

One project per account is enforced two ways. Where the key can read its account ID, the unique constraint refuses a second project directly. Where it cannot, the primary key on `stripe_payments.charge_id` (decision 4) does: the first sync of a second project finds its charges already recorded for another project, and the connection is refused and removed. Either way no payment is ever counted twice.

Disconnecting deletes the row. Hack a Track cannot delete the key at Stripe, so the page tells the owner to do that there.

### 4. One row per payment, updated in place

```
stripe_payments   charge_id (pk), project_id (fk), created_at,
                  currency, amount, amount_refunded, amount_disputed,
                  usd_rate (nullable)
```

Each read returns the current state of the charge, so sync upserts by `charge_id`. Running a sync twice changes nothing. `amount_refunded` only ever moves up (`greatest(old, new)`). `amount_disputed` is the amount of the charge's dispute unless the dispute was won or closed without funds being withdrawn, in which case it is zero.

```
net (minor units) = amount - amount_refunded - amount_disputed
net (USD)         = net * usd_rate / 10^exponent(currency)
```

Only succeeded, live-mode charges are stored. One mapping function is the only code that touches a Stripe charge object, and it returns exactly the stored fields, so customer data cannot reach the database or a log line. Stripe response bodies are never logged.

### 5. Sync

```
syncProject(connection, windowDays)
  -> decrypt key
  -> list succeeded charges created in the window, following pagination
  -> list disputes created in the window
  -> map and upsert; set last_synced_at; clear sync_error
```

| When | Window |
|---|---|
| On connecting, in the background | 30 days |
| Every hour, every connection | 35 days |
| Daily job | 90 days |
| Owner presses re-import | 90 days |

The hourly window covers the whole leaderboard period with a margin, so a refund of any payment on the board is seen within the hour. The daily pass catches refunds and disputes on older payments for the dashboard. A refund issued more than 90 days after its payment is not reflected; this is a stated limit.

Connections are synced one at a time with a pause between Stripe requests, so the job stays well inside Stripe's rate limits whatever the number of projects.

Failures:

- Stripe says the key is invalid or lacks permission: set `sync_error` to "key rejected" and stop retrying that connection until the owner pastes a new key. Figures already stored stay on the dashboard, marked with when they were last refreshed.
- Anything else (timeout, 5xx, rate limit): leave `sync_error` unset and try again at the next run.

A replacement key is accepted on a connected project only if it reads the same account: same account ID where known, otherwise at least one stored charge must be readable with it. To move a project to a different account, disconnect first.

Alternative considered: polling Stripe's event list, which mirrors what a webhook would have delivered. Rejected: it needs another permission, holds only 30 days, and reaches the same stored state as re-reading the charges.

### 6. US dollar conversion with stored daily rates

```
fx_rates   day, currency, usd_per_unit      primary key (day, currency)
```

The daily job fetches the European Central Bank's published reference rates (euro-based; converted to dollar-based on write). At upsert time a payment gets the rate for its day, or the most recent earlier day when that day has none (weekends). `usd_rate` is stored on the payment, so later rate changes cannot rewrite history. A currency the ECB does not list leaves `usd_rate` null; such payments are excluded from dollar totals and counted in an "unconverted" figure. Currency exponents come from `currencyDecimals` in `src/revenue.ts`.

Alternative considered: using each charge's settlement amount from Stripe. It only yields dollars for accounts that settle in dollars, and needs a further permission.

### 7. Reported sales through `/ingest`

```
{ key, type: "sale", amount: 1999, currency: "USD", id?: "order-42", visitor?: "…" }

reported_sales   project_id, ts, amount, currency, sale_id (nullable), visitor_id (nullable)
                 unique (project_id, sale_id)
```

A sale goes to its own table, not `events`, so no existing report needs to learn to skip it. `visitor` is optional for sales because they are usually sent from a server. The write key is public, so a reported sale is exactly as trustworthy as a reported page visit; that is why it is labelled on the dashboard and excluded from the leaderboard.

Alternative considered: requiring a personal access token for sales. More trustworthy, but it would put a write operation behind the read-only token and still would not make the numbers verifiable.

### 8. Reports

`src/revenue.ts` exports `getVerifiedRevenue(sql, project: VisibleProject, range)` (net, gross, refunded, payment count, unconverted count, per-day net, whether the project is connected, and when it was last synced) and `getReportedSales(sql, project, range)` (count and total per currency, per day). Both take a `VisibleProject`, so they inherit the visibility check. The dashboard, a new `get_revenue` MCP tool, and the REST API's report loader call these through `getRevenue`.

### 9. Leaderboard

`Totals` gains `revenueUsd`. `computeTotals` adds a second query: net USD from `stripe_payments` in the window, grouped by project owner, restricted to owners with `users.leaderboard_revenue = true` and to connections whose `last_synced_at` is within the last 24 hours. A `revenue` entry is added to `METRICS` (whole dollars, null when not positive), so ranking, ties, the viewer's own row, anonymous mode, and first-name-only output come from the existing `buildBoards` unchanged. The opt-in control sits next to the anonymous-mode control and is shown only to members with a connected project.

The freshness rule closes the one gap polling opens: without it a member could delete their key at Stripe and then refund everything, leaving an inflated figure on the board.

### 10. Configuration and feature switch

`STRIPE_KEY_ENCRYPTION_KEY`: 32 random bytes, base64. If it is unset, the Stripe section, the Stripe routes, the sync jobs, and the revenue board are absent, and startup logs one line saying so. If it is set but not 32 bytes, startup fails. Reported sales do not depend on it.

Changing the setting makes every stored key unreadable; each affected connection then shows "key rejected" and its owner pastes the key again. Rotation without that is out of scope.

`STRIPE_ALLOW_TEST_KEYS` exists for the integration check only: it accepts `rk_test_` keys and test-mode charges. Startup refuses it when `NODE_ENV` is `production`.

### 11. Retention and deletion

The daily job deletes `reported_sales` and `stripe_payments` older than the configured retention. `deleteProject` removes the connection, payments, and reported sales in its existing transaction.

## Risks / Trade-offs

- [The database holds a credential for every connected account] → Restricted and read-only by construction of the link, encrypted with a key that is not in the database, never logged or shown again, deleted on disconnect. A leak of both the database and the setting exposes read access to what each key permits, so the link requests the fewest permissions that work.
- [A member widens the key's permissions, or pastes a key with write access] → A full secret key is always refused. Beyond that the write probe (if task group 1 supports it) catches it; otherwise it is the member's own account and their own choice, and the page says so.
- [The prefilled key-creation address is undocumented and may change] → The page also lists the permissions in words, and the address is one constant.
- [A member inflates the board by paying themselves or connecting an unrelated business] → Not prevented. Stripe's fees make self-payment cost real money, and each account can be connected once. Stated in the leaderboard docs.
- [A member deletes the key to freeze a good figure] → Projects not synced in the last 24 hours drop off the board.
- [Many members are minors and cannot hold a Stripe account] → Stated on the board and in the docs; a second verified source is a later change.
- [Figures lag by up to an hour, and a sync can fail] → Last-synced time is shown beside verified revenue; transient failures retry hourly; the owner can re-import by hand.
- [An account with a very large number of payments makes the hourly sync slow] → Requests are paced and sequential; acceptable for Hack Club projects. An incremental sync is a later change if it is ever needed.
- [The rate source is unavailable] → The most recent stored rate is used; a payment with no usable rate is stored unconverted and converted by the next daily run.
- [A revenue figure is sensitive] → Opt-in, off by default, anonymous mode applies, and the board shows a rounded 30-day figure only.

## Migration Plan

1. Deploy with the new migration; with the encryption setting absent only reported sales are live.
2. Generate the encryption setting, set it in the deployment, and restart to enable connecting.

Rollback: redeploy the previous image. New tables are unused by old code. To withdraw the feature entirely, drop `stripe_connections` (which destroys the stored keys) and tell connected members to delete their keys at Stripe.

## Open Questions

- Whether to offer a longer backfill than 30 days for the dashboard. Additive.
- Whether a minimum number of payments should be required to appear on the board, as the engagement board requires 20 sessions. It is one constant.
