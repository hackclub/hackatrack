# Proposal

## Why

Hack a Track records a visitor's country and estimates session length from the gap between a visitor's first and last event. Owners cannot see where inside a country their visitors are, cannot see geography on a map, get a time-on-site figure that counts every one-page visit as zero seconds, and have no single number for how long visitors keep coming back.

## What Changes

- Derive region (state or province) and city for each event, alongside the country already derived. The IP address is still never stored.
- Add a geography report: a table of countries with their regions and cities nested underneath, and a world map that shades countries and marks cities. Pointing at a place shows its visitors and page visits.
- Group regions and cities with fewer than five visitors into "Other", so small places cannot single out individual visitors.
- Add a place overview: selecting a country, region or city opens the dashboard's reports restricted to that place.
- Measure time on site: the tracking snippet reports how long each page was visible, sent as a new engagement event. The dashboard shows average and median time on site per session.
- Add visitor lifespan: the share of visitors who came back on another day, and the average and median days between their first and last visit.
- Expose geography, lifespan, time on site and the place filter through MCP, and add the new fields to the CSV export.

Decided with the owner: the table-plus-map presentation with hover and click-through, and that both time on site and visitor lifespan are tracked and displayed.

Assumed, and cheap to change: a flat world map rather than a rotating globe; a five-visitor threshold for naming a region or city; a 30-minute cap on visible time counted from one page; the average session length stat on the dashboard is replaced by time on site.

Out of scope: time on each individual page, filtering by place in the retention table, and backfilling region or city for events already stored (those keep their country only).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

These four capabilities are defined by the `add-analytics-platform` change, which is not archived yet, so they have no main spec today. That change must be archived before this one. All deltas here add requirements; none rewrites an existing one.

- `event-ingestion`: derives region and city; accepts engagement time events; the snippet reports visible time.
- `analytics-reporting`: adds the geography report, world map, place overview, time on site, and visitor lifespan; engagement events must not alter existing counts.
- `mcp-access`: adds geography and lifespan tools and an optional place filter.
- `data-export`: export rows carry region, city and engagement seconds.

## Impact

- **Data**: `migrations/003_*.sql` adds `region`, `city_id` and `engaged_seconds` to `events`, a third event type, and two small lookup tables for region and city names. Stored event volume roughly doubles, because each page visit is followed by about one engagement event.
- **Code**: `src/ingest/derive.ts`, `src/routes/ingest.ts`, `tracker/t.js`, `src/reports.ts`, `src/leaderboard.ts` (its own session query must ignore engagement events), `src/routes/reports.tsx`, `src/views/dashboard.tsx`, `src/routes/mcp.ts`, `src/export.ts`, `scripts/seed.ts`.
- **Deployment**: `GEOIP_DB_PATH` must point at a GeoLite2 City database to get regions and cities. A Country database keeps working and yields countries only.
- **Dependencies**: a build-time-only map projection library to generate the world map asset from Natural Earth data (public domain). No new runtime dependency.
- **Privacy**: city-level location is finer than what is collected today, for an audience that includes minors. `docs/setup.md` and the landing page's "what is stored" section must be updated.
- **Snippet**: `/t.js` grows and is served with long cache headers, so sites pick up time-on-site measurement gradually.
