# Query performance

Measured on 2026-12-11 with `scripts/perf.ts` and `scripts/export-mem.ts`.

## Setup

- Postgres 17 in Docker Desktop on an Apple Silicon laptop, default settings (`shared_buffers` 128 MB, `work_mem` 4 MB, 2 parallel workers per query).
- One project with 3,000,000 events spread evenly over 90 days (about 33,000 a day), from about 200,000 visitors, plus 1,000,000 events in a second project so the indexes have something to exclude.
- Each number is the median of three runs after one warm-up run. Run-to-run variation on this setup was large (up to 2x on the bigger ranges), so read these as orders of magnitude.

## Dashboard reports

| Report | 7 days (233k events) | 30 days (1.0M events) | 90 days (3.0M events) |
|---|---|---|---|
| Overview (visitors, page visits, sessions) | 62 ms | 1184 ms | 3353 ms |
| Time series | 77 ms | 798 ms | 2550 ms |
| Engagement | 167 ms | 1582 ms | 4790 ms |
| Retention | 776 ms | 1026 ms | 1588 ms |
| Custom events | 30 ms | 368 ms | 1111 ms |
| Breakdown: page | 77 ms | 613 ms | 1981 ms |
| Breakdown: referrer | 183 ms | 954 ms | 2000 ms |
| Breakdown: UTM source | 19 ms | 322 ms | 997 ms |
| Breakdown: country | 74 ms | 622 ms | 1728 ms |
| Breakdown: device | 70 ms | 561 ms | 1602 ms |
| Breakdown: browser | 72 ms | 579 ms | 1644 ms |
| Breakdown: OS | 75 ms | 597 ms | 1738 ms |

The dashboard runs these in parallel, so a page takes roughly as long as its slowest report.

**The one-second target is met for 7-day ranges and for most reports at 30 days. It is not met for overview, engagement and retention at 30 days, or for anything at 90 days, on a project this size.** A project needs about a million events a month to reach these numbers; a site with 1,000 page visits a day has 30,000 events in a 30-day range and every report returns in tens of milliseconds.

## Indexes

Both indexes are used. A range scan for one project reads only the monthly partitions that overlap the range and uses an index-only scan:

```
Index Only Scan using events_2026_12_project_id_visitor_id_ts_type_idx on events_2026_12
```

- `(project_id, ts)` serves time-range filters.
- `(project_id, visitor_id, ts) include (type)` serves the session, engagement and retention queries, which read events in visitor and time order. Postgres merges the per-partition indexes instead of sorting.

Index-only scans depend on autovacuum having visited the table, which Postgres does automatically for insert-heavy tables.

## Where the time goes

Cost is close to linear in the number of events in the range: every report reads each event once. Unique-visitor counts cannot be pre-summed per day, because the same visitor on two days must count once, so there is no cheap shortcut.

Two changes already made:

- Breakdowns and the time series group once per visitor and value, then once per value, instead of using `count(distinct)`. This lets Postgres hash and parallelise and was about 2.7x faster.
- The covering index above removed a sort of every event in the range from the session queries.

If large projects become common, in rough order of value:

1. Raise `work_mem` (to 64 MB or so) and `shared_buffers` on the production database. The defaults used here are small.
2. Compute sessions once and share the result between overview and engagement, which currently each derive them.
3. Add a daily per-visitor rollup table (one row per project, day and visitor with page visit and session counts). Unique counts over a range then read one row per visitor-day instead of one per event. This is the rollup the design defers.

None of these changes what a report returns.

## Export

Exporting streams rows through a database cursor. With the Node heap capped at 96 MB:

| Rows exported | Peak heap | Peak process memory |
|---|---|---|
| 333,347 | 44 MB | 163 MB |
| 1,001,442 | 27 MB | 231 MB |
| 3,000,000 | 19 MB | 231 MB |

Memory does not grow with the size of the export. Three million rows (242 MB of CSV) took about 6 seconds.
