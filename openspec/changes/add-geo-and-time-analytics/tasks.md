# Tasks

## 1. Schema and place lookup

- [x] 1.1 Write `migrations/003_geo_engagement.sql`: add nullable `region`, `city_id`, and `engaged_seconds` to `events`, allow `engagement` as an event type, and create `regions` and `cities`; verify by a test that applies migrations to a database with existing events and finds them intact with the new columns null
- [x] 1.2 Replace `Geo.country` with `Geo.locate` returning country, region code, and city (ID, name, rounded coordinates) from a City reader, keeping the timezone fallback and Country-database compatibility; verify by unit tests for a city hit, a country-only hit, a timezone fallback, and nothing resolvable
- [x] 1.3 Upsert `regions` and `cities` on first sight behind an in-process set, and write `region` and `city_id` in the ingest insert; verify by a test that two events from the same city produce one `cities` row and that no stored row contains an IP or per-event coordinates
- [x] 1.4 Update `README` and `docs/setup.md` for the GeoLite2 City database and the new stored fields; verify the documented download and `GEOIP_DB_PATH` steps produce a city on a local event

## 2. Engagement events and snippet

- [x] 2.1 Accept `type: "engagement"` with `seconds` and `elapsed` in the ingest schema, cap seconds at 1800 and elapsed at 24 hours, reject non-positive seconds, and store the row backdated by `elapsed`; verify by tests for a valid event, the cap, zero seconds, and the stored timestamp
- [x] 2.2 Add visible-time tracking to `tracker/t.js` using `visibilitychange` and `pagehide`, flushing before an in-page navigation; verify by a browser test covering close after a visible period, a background-tab interval that is not counted, and a pushState navigation, and that the minified size is under 2.5 KB
- [x] 2.3 Document the engagement event for non-browser clients and the visible-time behavior in `docs/setup.md`; verify the documented HTTP example is accepted by a local instance

## 3. Reports

- [x] 3.1 Introduce the shared countable predicate and apply it in `sessionised`, `getOverview`, `getTimeseries`, `getBreakdown`, `getCustomEvents`, `getRetention`, `hasAnyEvents`, and `computeTotals` in `src/leaderboard.ts`; verify by a test that records every report and the leaderboard totals for a seeded project, inserts engagement rows including one three hours after the last page visit, and asserts every figure is unchanged
- [x] 3.2 Extend `getEngagement` with average and median time on site, measured share, and the estimate fallback; verify by tests for the 60s/120s case, 80 of 100 sessions measured, and a range with no measured session
- [x] 3.3 Implement `getLifespan`; verify by tests for the 1 March to 11 March visitor, 70 of 100 one-day visitors, and a visitor whose first visit precedes the range
- [x] 3.4 Implement `getGeography` with the nested country, region, city structure and the visitor-minimum folding into "Other"; verify by tests for nesting and ordering, a 3-visitor city folded, a 5-visitor city named, and events with no region or city
- [x] 3.5 Add the optional place argument to `getOverview`, `getTimeseries`, `getBreakdown`, and `getEngagement`, and `resolvePlace` returning a branded place after validating identifiers and the visitor minimum; verify by tests that filtered totals equal a hand count, that an under-minimum city is refused, and that an invalid identifier is refused

## 4. Dashboard

- [x] 4.1 Add `scripts/build-map.ts` to generate `src/views/world-map.ts` from Natural Earth 1:110m data in the Equal Earth projection, with the projection function shared with the server; verify the script is reproducible and that a test places a known city inside its country's bounding box
- [x] 4.2 Build the map component: shaded linked countries, linked city circles sized by visitors, `<title>` text, and the small hover-card script with keyboard focus support; verify by a rendering test that a country with visitors is a link with the expected title, a country without visitors is not a link, and no folded city appears, and manually that hover and focus show the card
- [x] 4.3 Replace the Countries panel with the geography table (expandable regions and cities, "Other" rows, links to place overviews); verify by a rendering test against seeded data and manually that rows expand without scripts
- [x] 4.4 Add the place overview routes and page through `resolveProject` and `resolvePlace`; verify by tests for a country, a region, a city, an under-minimum city showing the not-enough-visitors message, and 404 for an invisible project
- [x] 4.5 Replace the average session length stat with time on site (with its estimate or measured-share note) and add the visitor lifespan panel with its limits text; verify by a rendering test for the measured, partly measured, and estimated states, and that owner and admin still receive identical report markup
- [x] 4.6 Update the landing page's description of what is stored; verify each claim against the ingest code

## 5. MCP, export, and seed data

- [x] 5.1 Add `get_geography` and `get_lifespan` tools, the optional place input on the overview, time series, breakdown, and engagement tools, and update tool descriptions; verify by tests that each tool's output equals its report function's output and that under-minimum and invalid places return descriptive errors
- [x] 5.2 Add region, city, and visible seconds to the CSV export and document the columns; verify by a test that a city event and an engagement event round-trip through a CSV parser
- [x] 5.3 Extend `scripts/seed.ts` to generate regions, cities, and engagement events; verify `npm run seed` fills the map, the geography table, and time on site on a local dashboard, and `--clear` removes them
- [x] 5.4 Update `docs/mcp.md` with the new tools and place input; verify one documented call against a local instance

## 6. Integration check

- [ ] 6.1 Run the dashboard queries with engagement rows present against a seeded database of a few million events; verify each completes in under one second and record the result in `docs/performance.md`
- [x] 6.2 Load a dashboard page with the map and verify the compressed response stays under 100 KB; record the measured size in `docs/performance.md`
- [x] 6.3 Run the full path locally: install the snippet on a test page, browse, hide and close the tab, then confirm the visit's city on the map, its place overview, time on site, and lifespan, and the same figures over MCP

## Workflow follow-up

- Archive `add-analytics-platform` before archiving this change, so the four capabilities it extends exist as main specs.
- Archive this change after review.
