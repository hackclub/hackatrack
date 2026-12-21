# Tasks

## 1. Restricted key check

Needs a test-mode restricted key from any Stripe account. Groups 3 to 6 are built against a stubbed Stripe and do not wait for this; group 7 does.

- [ ] 1.1 Using Stripe's current documentation and a test account, establish the address of the key-creation page with a name and permissions preselected, and the fewest permissions that let a key list charges, list disputes, and read its own account ID; record the address, the permissions, and what the member is shown in `docs/stripe.md`; verify a key created from the address lists a test charge. If no prefilled address works, record that and the permissions to tick by hand
- [x] 1.2 With that key, record in `docs/stripe.md` the status and error body Stripe returns for a revoked key, for a read the key lacks permission for, and for an empty write request the key lacks permission for; verify the doc states whether a permission refusal comes before parameter validation, and, if it does, add the write probe to connect (3.5 was built without it, since it cannot be relied on until this is known)

Known on 2026-12-18 from the link TrustMRR gives its users: the address is `https://dashboard.stripe.com/apikeys/create?name=...&permissions[0]=rak_charge_read&...`. The settings page now links to it with `rak_charge_read` and `rak_dispute_read`. 1.1 still has to confirm that `rak_dispute_read` is accepted and that a key made this way lists a test charge.

Checked on 2026-12-18 with a live key made from the link (results in `docs/stripe.md`): the link preselects Read on Charges and Disputes; listing charges and disputes returns 200; `/v1/account` and ungranted reads return 403 `more_permissions_required`; an unknown key returns 401. Left for 1.1: the account had no payments, so no real charge has been listed. For 1.2 the owner approved one empty create-charge request: it returned 403 `more_permissions_required`, so a permission refusal comes before parameter validation, and the write check was added to connect.

## 2. Reported sales

- [x] 2.1 Write the migration for `reported_sales` with its unique `(project_id, sale_id)` constraint; verify by a test that a duplicate sale ID is rejected by the database and two sales without an ID both insert
- [x] 2.2 Accept `type: "sale"` on `/ingest` with integer `amount`, three-letter `currency`, optional `id` and `visitor`, inserting into `reported_sales`; verify by tests for a valid sale, zero, negative and fractional amounts, an unknown currency, a repeated sale ID counted once, and that no row is added to `events`
- [x] 2.3 Implement `getReportedSales` and the dashboard panel with per-currency totals, per-day figures, and the self-reported label; verify by a test with sales in two currencies and a rendering test that the label is present
- [x] 2.4 Document reporting a sale in `docs/setup.md`, including that the write key is public and reported sales are not verified; verify the documented request is accepted by a local instance

## 3. Stripe connection

- [x] 3.1 Add `STRIPE_KEY_ENCRYPTION_KEY` and the test-only `STRIPE_ALLOW_TEST_KEYS` to the config loader and `.env.example`, with the feature off and one startup log line when the first is unset; verify by tests that a value that is not 32 bytes fails startup, that the test-only setting is refused in production, and that with the key unset the service serves reported sales and the Stripe routes return not-found
- [x] 3.2 Write the migration for `stripe_connections`, `stripe_payments`, and `fx_rates`; verify by a test that a second project cannot take an already connected account ID, a project cannot hold two connections, and a charge ID cannot be stored for two projects
- [x] 3.3 Implement key encryption (AES-256-GCM, random nonce, project ID as associated data); verify by tests that a value round-trips, that the stored value does not contain the key, that two encryptions of one key differ, and that a ciphertext moved to another project or altered by one byte fails to decrypt
- [x] 3.4 Implement the Stripe reader over plain HTTPS: list charges and disputes for a window with pagination, read the account ID when permitted, and classify failures as key rejected, not permitted, or temporary; verify against a stubbed Stripe by tests for two pages of charges, each failure class, and that no error or log output contains the key
- [x] 3.5 Implement owner-only connect: prefix check, read check, optional write probe (per 1.2), account ID, encrypt and store; verify against the stub by tests for a successful connection, a full secret key refused with no request made, a test-mode key, a key Stripe rejects, a key that cannot read charges, an account already connected elsewhere, an admin on a shared project being refused, and that the database holds no plaintext key
- [x] 3.6 Accept a replacement key on a connected project only for the same account; verify by tests for the same account accepted and `sync_error` cleared, and a different account refused with the connection unchanged
- [x] 3.7 Implement owner-only disconnect and extend `deleteProject` to remove the connection, payments, and reported sales; verify by tests that both leave no rows for the project
- [x] 3.8 Add the Stripe section to project settings: the link and three steps, what the key can read and what is stored, the key's last four characters, last refreshed, the key-rejected state with a replace form, re-import, and disconnect with the reminder to delete the key at Stripe; verify by a rendering test for the unconnected, importing, connected, and key-rejected states, that the key never appears in the page, and that the section is absent when Stripe is unconfigured

## 4. Verified payments

- [x] 4.1 Implement the single mapping from a Stripe charge and its dispute to the stored fields and the upsert with non-decreasing refunds; verify by tests for a new payment, the same payment read twice, a partial then a full refund, a dispute that is open, lost, and won, and that failed and test-mode charges are skipped
- [x] 4.2 Verify data minimisation by a test that feeds a charge containing a customer name, email, and card details through a sync and asserts none of those strings appear in any table or in captured log output
- [x] 4.3 Implement `syncProject` with a window in days, setting `last_synced_at`, recording a rejected key in `sync_error` without further retries, and leaving temporary failures to the next run; verify against the stub by tests for each outcome and that running it twice changes nothing
- [x] 4.4 Refuse and remove a new connection whose first sync finds a charge already stored for another project; verify by a test that the first project's payments are untouched and the second project ends unconnected
- [x] 4.5 Run the first sync in the background on connect (30 days), add the hourly job over every connection (35 days) with pacing between requests, and the owner's re-import action (90 days); verify by tests that three earlier payments appear after connecting, that the hourly job skips key-rejected connections, and that one failing connection does not stop the others
- [x] 4.6 Implement the daily fetch of ECB reference rates into `fx_rates` and rate assignment at upsert with fallback to the latest earlier day and later conversion of unconverted payments; verify by tests for a euro payment at a known rate, a weekend payment, a zero-decimal currency, an unlisted currency, and that a later rate change leaves a stored payment unchanged
- [x] 4.7 Extend the daily job with the 90-day sync and deletion of payments past retention; verify by a test that old rows are gone and current ones remain

## 5. Revenue reports

- [x] 5.1 Implement `getVerifiedRevenue` over a visible project and range, including last-synced time; verify by tests for the partial-refund and lost-dispute cases, mixed currencies, an unconverted payment counted separately, and an unconnected project
- [x] 5.2 Add the verified revenue panel to the dashboard with the last-refreshed time, and the connect invitation for owners of unconnected projects; verify by a rendering test that owner and admin receive identical report markup for a shared connected project
- [x] 5.3 Add a read-only `get_revenue` MCP tool returning verified and reported figures; verify by tests that its output equals the report functions' output and that an invisible project returns not-found
- [x] 5.4 Add verified revenue to the `revenue` section of the shared report loader and its API schema so the API and its documentation include it; verify by the API's schema-conformance test
- [x] 5.5 Document verified revenue, creating and deleting the key, what is stored, refresh times, and conversion in `docs/stripe.md` and `docs/mcp.md`; verify each statement about stored data against the mapping function and the migration

## 6. Leaderboard

- [x] 6.1 Add `users.leaderboard_revenue` (default false), extend `computeTotals` with net verified dollars per opted-in owner from connections synced in the last 24 hours, and add the `revenue` metric; verify by tests that totals add up across a member's projects, exclude payments older than 30 days, drop after a refund, ignore reported sales, omit members who have not opted in, and omit a project last synced more than 24 hours ago
- [x] 6.2 Add the revenue board to the leaderboard page and the opt-in control beside anonymous mode, shown only to members with a connected project; verify by tests that the default is off, that opting in and out takes effect on the next load, that anonymous mode hides the name, and that the rendered board contains no project name, account identifier, or individual payment
- [x] 6.3 Update `docs/leaderboard.md` with how the revenue board is computed, that it is opt-in, the freshness rule, and its known limits (self-payment, members who cannot hold a Stripe account); verify the described computation against `computeTotals`

## 7. Integration check

- [ ] 7.1 In Stripe test mode against a running container with `STRIPE_ALLOW_TEST_KEYS` on: connect with a key made from the link in 1.1, make a payment, refund part of it, re-import, and confirm the dashboard, MCP, and leaderboard (after opting in) agree; delete the key at Stripe and confirm the key-rejected state; then disconnect and confirm the revenue is gone. Verify each step and record the outcome in the change's review notes

## Workflow follow-up

- Archive `add-analytics-platform` before archiving this change, so `leaderboard` exists as a main spec.
- Generate `STRIPE_KEY_ENCRYPTION_KEY` and set it on Orchard only after task group 7 passes.
- Archive this change after review.
