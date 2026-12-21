# Design

## Context

Motivation and scope are in `proposal.md`; required behavior is in `specs/`.

Observed in the code:

- `src/ingest/derive.ts` opens a GeoLite2 **Country** database through the `maxmind` package and exposes `Geo.country(ip, timezone)`, falling back to `countries-and-timezones`. `src/routes/ingest.ts` validates events with a zod schema whose `type` is `pageview | custom` and inserts one row per event.
- Every report in `src/reports.ts` takes `(sql, project: VisibleProject, range)`. Sessions are derived at query time by `sessionised()` with `lag(ts)` and a 30-minute gap. `getEngagement` computes `avgSessionSeconds` as `max(ts) - min(ts)` per session, so a one-page session is 0 seconds.
- `src/leaderboard.ts::computeTotals` has its own copy of the session window query over all projects.
- The dashboard (`src/views/dashboard.tsx`) is server-rendered Hono JSX with inline SVG charts and `<title>` tooltips; there is no client framework or bundler.
- `getRetention` already scans all of a project's retained events to find each visitor's first-seen week.

## Goals / Non-Goals

**Goals:**

- Region, city, and visible time are derived at ingest and stored on the event, so reports stay plain SQL over one table.
- The place filter is one optional argument on existing report functions, so the dashboard, MCP, and any later API get it without separate code.
- Adding engagement events cannot silently inflate any existing number.
- The map works without page scripts and adds no runtime dependency.

**Non-Goals:**

- A rotating 3D globe, map zoom or pan.
- Time on each individual page, and a place filter on retention cohorts.
- Backfilling region or city for stored events.
- Storing coordinates per event.

## Decisions

### 1. GeoLite2 City replaces Country as the recommended database

`Geo` gains `locate(ip, timezone) -> { country, region, city }`. The reader is opened as a City reader; a City record contains the country, the first subdivision, and the city. If the file is a Country database the same lookup returns the country and nulls for the rest, so existing deployments keep working until the file is swapped. The timezone fallback yields a country only.

Alternative considered: a paid or hosted geolocation API. Rejected: it would send every visitor IP to a third party, which contradicts what the product says it stores.

### 2. Places stored as codes on the event, names in two lookup tables

```
events   + region   text      ISO 3166-2 code, e.g. "US-CA"; null when unknown
         + city_id  integer   GeoNames ID from the database; null when unknown
regions  code (pk), name
cities   id (pk), name, country, region, lat, lon      lat/lon rounded to 1 place
```

`regions` and `cities` are upserted at ingest the first time a place is seen, behind an in-process set so known places cost no query. Coordinates live once per city, never per event, and come from the database's city-level location, rounded to one decimal place (about 11 km) so the stored point says no more than the city's name does. On a 1000-unit-wide world map that rounding moves a marker by less than a third of a unit.

Alternative considered: storing region and city names as text on each event. Rejected: it roughly doubles those columns' size on the largest table, and two cities with the same name in one region would merge.

### 3. Engagement is a third event type in `events`, backdated to its page visit

```
snippet                                   server
page shown   -> start counting
page hidden  -> stop; send { type: engagement, seconds, elapsed }
                                          ts = received - elapsed   (elapsed capped at 24 h)
                                          engaged_seconds = min(seconds, 1800)
```

`seconds` is the visible time since the last send; `elapsed` is the wall-clock time since the page visit was sent. Backdating places the engagement row next to its page visit, so it falls inside the right session even when a tab is closed hours later. A page that is hidden and shown several times sends several events; their seconds add up.

Alternative considered: a separate `page_time` table. It would leave existing queries untouched, but would need its own monthly partitions, retention job, project deletion, and export path. Keeping one table reuses all of those; the cost is decision 4.

Alternative considered: a heartbeat every N seconds. Rejected: many more events for the same information, and `pagehide` plus `visibilitychange` is reliable on current browsers, including mobile.

### 4. One "countable" predicate, used by every count

Engagement rows must not open sessions or add visitors. A single exported SQL fragment, `type <> 'engagement'`, is applied in `sessionised()`, `getOverview`, `getTimeseries`, `getBreakdown`, `getRetention`, `hasAnyEvents`, and `computeTotals` in `src/leaderboard.ts`. Session numbers are assigned from countable rows only; engagement rows are then joined to the latest session of the same visitor that started at or before their `ts`.

The guard against a missed call site is a test, not review: seed a project, record every report's output, insert engagement rows (including one dated three hours after the last page visit), and assert every pre-existing figure is unchanged.

### 5. Time on site: measured when available, estimated otherwise

Per session, time on site is the sum of `engaged_seconds`. `getEngagement` returns, in addition to its existing fields:

```
avgTimeOnSiteSeconds, medianTimeOnSiteSeconds   over sessions with any measured time
measuredShare                                    measured sessions / all sessions
estimated                                        true when measuredShare is 0
```

When no session is measured the two figures are computed from `max(ts) - min(ts)`, as today, with `estimated: true`. `avgSessionSeconds` stays in the result so existing MCP callers do not break; the dashboard stat it fed is replaced by time on site, with a small "estimate" or "N% of sessions measured" note.

Alternative considered: blending measured and estimated sessions into one average. Rejected: the estimate is systematically lower, so the blended number would drift upward as sites pick up the new snippet, with no real change in behavior.

### 6. Visitor lifespan as one query

`getLifespan(sql, project, range)` takes the visitors with a countable event in the range, finds each one's first and last countable event across all retained events, and returns `visitors`, `returning` (seen on two or more UTC days), `returningShare`, `avgLifespanDays`, and `medianLifespanDays` (both over returning visitors, one decimal). It has the same cost profile as `getRetention`, which already scans the project's events by visitor.

### 7. Geography report and the visitor minimum

`getGeography(sql, project, range)` groups countable events by `(country, region, city_id)` with distinct visitors and page visits, then folds in application code: any region or city under `GEO_MIN_VISITORS` (default 5) is merged into an "Other" row under its parent. Folding happens in one function that both the table and the map consume, so the map cannot show a place the table hides.

A visitor seen in two places in the range counts in both, the same rule the referrer breakdown uses.

### 8. Place filter on report functions

```
type Place = { country: string; region?: string; cityId?: number }
getOverview / getTimeseries / getBreakdown / getEngagement (sql, project, range, place?)
```

`place` adds `and country = … [and region = …] [and city_id = …]` to the shared range predicate. A `resolvePlace(project, range, input)` step validates the identifiers and applies the visitor minimum for regions and cities before any report runs; it returns a branded `VisiblePlace`, mirroring how `VisibleProject` forces the visibility check. No new index: the filter narrows rows already selected by `(project_id, ts)`.

Routes: `/projects/:id/places/:country`, `/:country/:region`, `/:country/:region/:city`, each through `resolveProject` then `resolvePlace`.

### 9. Map as server-rendered inline SVG

```
build time:  Natural Earth 1:110m countries  --scripts/build-map.ts-->  src/views/world-map.ts
             (one path per ISO country code, Equal Earth projection, committed)
request:     fill class per country from visitor count (5 steps, log scale)
             <a href=place url><title>Germany: 310 visitors, 902 page visits</title>
               <use href="/world-map.svg#DE"/></a>
             <a href=place url><circle r ~ sqrt(visitors)><title>…</title></circle></a>
```

The projection formula is a few lines shared by the build script and the server, which uses it to place city circles. Links and `<title>` give click and hover with no script. A small inline script (no library) upgrades the hover to a styled card that follows the pointer and also appears on keyboard focus. The geography table below the map carries the same data for screen readers.

The outlines themselves are not repeated in every page. They are served once at `/world-map.svg` as an SVG of `<path id="DE">` definitions, cacheable for a day, and each page refers to a country with `<use>`. The outlines are about 87 KB (25 KB compressed) and never change between requests, so inlining them would have added that to every dashboard load; with the reference, a dashboard page with the map is about 13 KB compressed. The file is same-origin, holds no data, and needs no sign-in. Without it the table still shows everything.

Territories with no ISO code of their own (Northern Cyprus, Somaliland) are drawn but cannot be selected.

Alternative considered: a client-side map library. Rejected: it brings a bundler or CDN dependency and tile requests to a third party from an analytics dashboard.

### 10. Snippet changes

`tracker/t.js` tracks visible time with `visibilitychange` and `pagehide`, flushes before recording an in-page navigation, and sends with the existing `sendBeacon` path. Size budget rises from 2 KB to 2.5 KB minified.

## Risks / Trade-offs

- [City-level location for an audience that includes minors] → No coordinates or IP are stored, places under five visitors are never named in any channel, and the setup docs and landing page state what is collected.
- [A missed "countable" call site inflates sessions or visitors silently] → The invariance test in decision 4 runs every report before and after engagement rows are added.
- [Event volume roughly doubles] → Engagement rows are narrow, partitions and retention are unchanged, and the open performance task from `add-analytics-platform` (8.6) is re-run with engagement rows included.
- [`pagehide` does not fire when a browser is killed or a device loses power] → Those sessions are unmeasured and excluded from the average; `measuredShare` makes the gap visible.
- [A client sends inflated `seconds`] → Capped at 30 minutes per event; the write key is public, so this is the same exposure as forged page visits.
- [Client clock or `elapsed` is wrong] → `elapsed` is a duration, not a timestamp, so clock skew does not matter; it is capped at 24 hours.
- [`/t.js` is cached for a long time, so measurement rolls out gradually] → Until a site's visitors have the new snippet the dashboard shows the estimate or a low measured share, both labelled.
- [The map adds weight to every dashboard page] → 1:110m geometry with coordinates rounded to one decimal, served once as a cached file rather than inline; the task list checks the compressed page size.
- [Safari clears script-written storage after about a week without interaction, so lifespan undercounts] → Stated on the dashboard and in the docs; no technical fix without a different identifier.

## Migration Plan

1. Deploy with migration `003`: nullable columns on `events` (no table rewrite), the widened type constraint, and the two lookup tables.
2. Swap the GeoIP file for GeoLite2 City and restart. Until then, countries continue as before.
3. The new snippet reaches sites as caches expire.

Rollback: redeploy the previous image. Old code ignores the new columns; engagement rows would be counted by old report code, so on rollback delete rows where `type = 'engagement'` or roll forward instead.

## Open Questions

- Whether the visitor minimum should be configurable per project. It is a single deployment setting for now.
