# Review notes

Implementation run of 2026-12-17. Task group 2 (reported sales) only.

## Done and verified

- Tasks 2.1 to 2.4. `npm test`: 228 tests across 14 files pass, 14 of them in `test/revenue.test.ts`. `npm run typecheck`, `npm run lint` and `npm run build` succeed.
- The sale request documented in `docs/setup.md` was sent as written (write key swapped) to a local instance and returned 202. Sending it again returned 202 and stored nothing new. A fractional amount returned 400. The dashboard showed $64.99 from 2 sales and €30.00 from 1 sale, apart, under the label "Self-reported, not verified".

## Not started, and why

- **Task group 1** was the Stripe platform and access check. Superseded on 2026-12-18: the owner chose member-supplied read-only restricted keys instead of Connect, so no platform account is needed. Group 1 is now a short check with a test-mode key, and groups 3 to 6 are built against a stubbed Stripe without waiting for it.
- Groups 3 to 7 follow from group 1.

## Done early, from later tasks

- Reported sales are removed by the daily job once they are older than the retention period, with the same cutoff as events (`deleteExpiredSales`, tested). This is the reported-sales half of task 4.6; the task stays open for payments and state rows.
- Reported sales go with their project: `reported_sales.project_id` references `projects` with `on delete cascade` (tested). This is the reported-sales part of task 3.5.
- The shared report loader has a `revenue` section holding `reported`, so the REST API and its documentation already include reported sales (`include=revenue`). Task 5.4 then only has to add `verified` beside it.

## Deviations from the design

- The sales panel is shown only when the selected range has reported sales, so projects that sell nothing do not get an empty panel.
- Amounts are limited to 1,000,000,000,000 in the smallest unit, and the currency must be an ISO 4217 code the runtime knows. Lower-case codes are accepted and stored upper-case.
- A refund cannot be reported. The docs say so.

## Still an assumption

- That "track sales data in the dashboard ... just an api call" means projects send their own sales to `/ingest` with the write key. If it meant reading sales from Stripe directly, group 2 is not what was wanted and the verified-revenue groups cover it instead.
