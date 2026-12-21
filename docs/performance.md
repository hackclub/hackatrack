# Query performance

Measured on 2026-12-17 with `scripts/perf.ts`. The export memory figures further down are from 2026-12-11 with `scripts/export-mem.ts`.

## Setup

- Postgres 17 in Docker Desktop on an Apple Silicon laptop, default settings (`shared_buffers` 128 MB, `work_mem` 4 MB, 2 parallel workers per query).
- One project with 3,000,000 events spread evenly over 90 days (about 33,000 a day), from about 200,000 visitors, plus 1,000,000 events in a second project so the indexes have something to exclude.
- Of those events 55% are page visits, 35% are engagement events (time on page) and 10% are custom events. Each visitor stays in one of 35 cities in 35 regions of 7 countries; one visitor in eleven has a country only.
- Each number is the median of three runs after one warm-up run. Run-to-run variation on this setup was large (up to 2x on the bigger ranges), so read these as orders of magnitude.

## Dashboard reports

| Report | 7 days (233k events) | 30 days (1.0M events) | 90 days (3.0M events) |
|---|---|---|---|
| Overview (visitors, page visits, sessions) | 52 ms | 874 ms | 2787 ms |
| Time series | 81 ms | 634 ms | 2135 ms |
| Engagement and time on site | 308 ms | 1714 ms | 6065 ms |
| Retention | 651 ms | 904 ms | 1558 ms |
| Custom events | 41 ms | 433 ms | 1502 ms |
| Geography (countries, regions, cities) | 493 ms | 1506 ms | 2146 ms |
| Visitor lifespan | 812 ms | 2011 ms | 3415 ms |
| Breakdown: page | 105 ms | 507 ms | 1493 ms |
| Breakdown: referrer | 122 ms | 656 ms | 2041 ms |
| Breakdown: UTM source | 25 ms | 323 ms | 999 ms |
| Breakdown: country | 102 ms | 469 ms | 1373 ms |
| Breakdown: device | 110 ms | 497 ms | 1441 ms |
| Breakdown: browser | 111 ms | 505 ms | 1491 ms |
| Breakdown: OS | 117 ms | 509 ms | 1498 ms |

The dashboard runs these in parallel, so a page takes roughly as long as its slowest report.

**The one-second target is met for 7-day ranges, including the three reports added with geography and time on site. At 30 days it is met by everything except engagement, geography and visitor lifespan. It is not met for most reports at 90 days, on a project this size.** A project needs about a million events a month to reach these numbers; a site with 1,000 page visits a day has about 50,000 events in a 30-day range, far below them. A project with 78,000 events in 30 days rendered its whole dashboard, every report included, in 0.27 seconds on the same machine.

Notes on the three newer reports:

- Engagement now also places each engagement event in its session, which is why it is the slowest report on long ranges.
- Geography reads the region and city of each event, which the covering index does not hold, so it visits the table where a country breakdown does not.
- Visitor lifespan reads every retained event of the visitors active in the range, not only the range, so it costs more than its range suggests and grows less with the range.

The mix of events changed for this run (a third are now engagement events, which most reports skip), so the older reports' figures are not comparable row by row with earlier versions of this page.

## Page size

Measured on a seeded project with 18 countries and 48 cities on the map, compressed with `gzip -9`:

| Response | Uncompressed | Compressed |
|---|---|---|
| Dashboard page with the map and geography table | 94 KB | 12.7 KB |
| Country outlines, `/world-map.svg` (fetched once, cached for a day) | 83 KB | 25.5 KB |
| Place overview page | 20 KB | 4.1 KB |

A first visit to a dashboard downloads about 38 KB compressed for the page and the outlines together, against a budget of 100 KB. Later visits download the page only. The app does not compress responses itself; this assumes the proxy in front of it does.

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
3. Add `region` and `city_id` to a covering index, or fold them into the rollup below, so geography stops visiting the table.
4. Add a daily per-visitor rollup table (one row per project, day and visitor with page visit and session counts). Unique counts over a range then read one row per visitor-day instead of one per event, and visitor lifespan reads first and last days from it. This is the rollup the design defers.

None of these changes what a report returns.

## Export

Exporting streams rows through a database cursor. With the Node heap capped at 96 MB:

| Rows exported | Peak heap | Peak process memory |
|---|---|---|
| 333,347 | 44 MB | 163 MB |
| 1,001,442 | 27 MB | 231 MB |
| 3,000,000 | 19 MB | 231 MB |

Memory does not grow with the size of the export. Three million rows (242 MB of CSV) took about 6 seconds.
