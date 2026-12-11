# Tasks

## 1. Confirm Hack Club Auth details

- [ ] 1.1 Register an OAuth client with Hack Club Auth for local development and record the client ID, secret, and redirect URI in `.env.example` (names only, no values); verify by completing an authorization redirect in a browser
- [ ] 1.2 Call the userinfo endpoint with a real token and record in `docs/auth.md` which scopes return `sub`, `email`, `name`, and `slack_id`, and whether PKCE is accepted; verify the doc lists an observed response shape. If `slack_id` or `email` cannot be obtained, stop and raise it with the owner before continuing

## 2. Project scaffolding

- [x] 2.1 Initialise the Node + TypeScript project with Hono, postgres.js, and Vitest, plus lint and typecheck scripts; verify `npm run typecheck` and `npm test` both exit successfully on an empty suite
- [x] 2.2 Add Docker Compose with Postgres for development and tests, and a typed config loader that fails fast on missing required variables; verify the service starts against the compose database and exits with a clear message when `DATABASE_URL` is unset
- [x] 2.3 Add the SQL migration runner and a `GET /healthz` route that checks the database; verify `/healthz` returns 200 with the database up and 503 with it down

## 3. Schema

- [x] 3.1 Write migrations for `users`, `sessions`, `access_tokens`, `admins`, `admin_changes`, and `projects` with the constraints in design.md; verify by a test that applies migrations to an empty database and asserts the unique constraints reject duplicates
- [x] 3.2 Write the migration for the monthly-partitioned `events` table with its two indexes, and a function that creates the current and next month's partitions; verify by a test that inserts events in two different months and finds them in separate partitions

## 4. Sign-in, sessions, and tokens

- [x] 4.1 Implement OAuth start and callback using discovery, `state`, and the code exchange, upserting the user on `oauth_sub` and refreshing email, name, and Slack ID; verify with tests against a stubbed provider covering first sign-in, returning sign-in with a changed email, missing Slack ID, and an invalid `state`
- [x] 4.2 Implement server-side sessions with the cookie settings in design.md, sign-out, and the redirect to sign-in for unauthenticated dashboard requests; verify by tests that a signed-out session cookie is rejected
- [x] 4.3 Implement personal access token create, list, and revoke with hashed storage and `last_used_at`; verify by tests that the value is returned once, is absent from the list, and is rejected after revocation
- [x] 4.4 Implement the single auth middleware that resolves a session cookie or bearer token to one viewer object, and the Origin check on state-changing requests; verify by tests that both credential types yield the same viewer and that a write key is rejected
- [x] 4.5 Build the tokens page (create, list, revoke); verify manually in a browser that a new token's value is shown once and gone on reload

## 5. Roles and visibility

- [x] 5.1 Implement per-request role resolution from Slack ID (superadmin from config, admin from `admins`); verify by unit tests for user, admin, superadmin, and a user with no Slack ID
- [x] 5.2 Implement `resolveProject` and `resolveOwnedProject` as the only ways to obtain a project for reading and for mutating; verify by a table-driven test covering owner, other user, admin, and superadmin against shared and unshared projects
- [x] 5.3 Build the superadmin admin-management page: add and remove by Slack ID, refusal for the superadmin's own ID, and the change record; verify by tests that a non-superadmin gets refused, that add and remove write `admin_changes` rows, and that a removed admin's next request loses access
- [x] 5.4 Build the admin project list showing own projects plus all shared projects; verify by a test that an unshared project owned by someone else never appears and returns 404 when requested directly
- [x] 5.5 Document the roles and the `SUPERADMIN_SLACK_ID` setting in `docs/admin.md`; verify the documented steps for adding an admin work as written

## 6. Projects

- [x] 6.1 Implement project creation with name uniqueness per owner, write key generation, and the sharing option defaulting to on with the YSWS notice; verify by tests for default shared, opted-out, and duplicate name, and that the rendered form contains the notice text
- [x] 6.2 Implement project settings: rename, sharing toggle with the notice, allowed origins, and write key rotation; verify by tests that turning sharing off hides the project from an admin immediately and that a rotated key's predecessor is rejected at ingest
- [x] 6.3 Implement project deletion with typed-name confirmation, removing events and keys; verify by tests that a wrong confirmation deletes nothing and a correct one removes the project's events
- [x] 6.4 Build the setup page shown after creation and on empty projects, with the copy-ready snippet and an HTTP example for non-browser clients; verify manually that pasting the snippet into a local HTML page produces an event

## 7. Ingestion

- [x] 7.1 Implement `POST /ingest` with body size cap, schema validation, write-key lookup with a short-lived cache, and the 202/400/401-style responses; verify by tests for a valid page visit, unknown key, malformed body, and oversized body
- [x] 7.2 Implement client IP resolution with the `TRUSTED_PROXY` setting and the in-memory per-IP rate limiter behind an interface; verify by tests that the limit triggers a rate-limit response, resets after the window, does not affect another IP, and that the forwarded header is ignored unless trusted
- [x] 7.3 Implement country derivation from the GeoLite2 database with the timezone fallback and unknown marker, and confirm no IP reaches the insert; verify by tests for each of the three outcomes and an assertion that stored rows contain no IP or user-agent
- [x] 7.4 Implement user-agent parsing to device class, browser, and OS, bot discarding, referrer-host extraction, and UTM capture; verify by tests with sample user-agents, a crawler, a referred visit, and a direct visit
- [x] 7.5 Implement the allowed-origins check and permissive CORS for `/ingest`; verify by tests that a disallowed origin is rejected, an empty list accepts any origin, and a request with no Origin header is accepted
- [x] 7.6 Write the tracking snippet (`/t.js`): visitor ID in localStorage with in-memory fallback, page visit on load, single-page-app navigation, timezone, and the custom event function; verify by a browser test covering a multi-page load, a pushState navigation, a returning visit reusing the ID, and localStorage disabled, and that the minified size is under 2 KB
- [x] 7.7 Implement the daily retention job that drops partitions older than the configured window and creates upcoming partitions; verify by a test that events past the window are gone and current ones remain
- [x] 7.8 Write `docs/setup.md` covering the snippet, custom events, the HTTP API for native apps, what is and is not collected, and the consent note for the localStorage ID; verify every example request in the doc succeeds against a local instance

## 8. Reporting and dashboard

- [x] 8.1 Implement the audience totals and time series reports over a resolved project and date range; verify by tests with seeded events that match the totals scenario in the spec
- [x] 8.2 Implement query-time sessions with the 30-minute gap and the engagement report; verify by tests for the 10:00/10:10/11:00 case and the single-page session rate
- [x] 8.3 Implement the breakdown report for page, referrer, UTM source, country, device, browser, and OS, and the custom event counts report; verify by tests for ordering, the unknown-country entry, and occurrences versus unique visitors
- [x] 8.4 Implement weekly retention cohorts, marking weeks that have not elapsed as unavailable; verify by a test reproducing the 100-visitor, 25-returning case and a recent cohort
- [x] 8.5 Build the project dashboard page with server-rendered SVG charts, a date range selector, and the empty-project setup state; verify manually with seeded data that changing the range updates every panel, and by a test that an admin and the owner receive identical HTML for the report sections
- [ ] 8.6 Check report query plans against a seeded database of a few million events and confirm the indexes are used; verify each dashboard query completes in under one second and record the result in `docs/performance.md`

## 9. Export

- [x] 9.1 Implement the streamed CSV export route with cursor-based reads, correct quoting, and session-or-token auth through `resolveProject`; verify by tests for a date range, an empty range, fields containing commas, quotes, and newlines round-tripping through a CSV parser, and 404 for an invisible project
- [x] 9.2 Add the export control to the dashboard and document scripted export with a token in `docs/setup.md`; verify by exporting one million seeded events while observing that process memory stays flat

## 10. MCP

- [x] 10.1 Confirm the current MCP TypeScript SDK's streamable HTTP transport usage inside a Hono app from the SDK documentation, then mount a stateless `/mcp` endpoint behind the auth middleware; verify by connecting with the MCP Inspector using a personal access token, and that no token, a revoked token, and a write key are each rejected
- [x] 10.2 Implement `list_projects`, `get_overview`, `get_timeseries`, `get_breakdown`, `get_custom_events`, `get_retention`, and `get_engagement` on top of the reporting functions with schema-validated input and descriptive errors; verify by tests that each tool's output equals the corresponding report function's output, that an invisible project returns not-found, and that an unknown dimension lists the accepted ones
- [ ] 10.3 Add the MCP endpoint URL and copy-ready connection instructions for common agent tools to the tokens page and `docs/mcp.md`; verify by following the documented steps to connect one real client and list projects

## 11. Packaging and end-to-end check

- [x] 11.1 Add a Dockerfile and a README covering configuration, single-instance deployment, and the GeoLite2 database; verify the built image starts, runs migrations, and serves `/healthz`
- [ ] 11.2 Run the full path against the container: sign in, create a shared and an unshared project, send events with the snippet, view the dashboard, export CSV, read the same numbers over MCP, add an admin as superadmin and confirm they see only the shared project, then remove them and confirm access is gone; verify each step and record the outcome in the change's review notes

## 12. Leaderboard, product name and landing page

- [x] 12.1 Add `users.leaderboard_anonymous`, a totals query over the last 30 days per project owner, and a short-lived cache; verify by tests that totals add up across a member's projects and exclude events older than the window
- [x] 12.2 Add the public `/leaderboard` page with page-visit, visitor and engagement boards, the signed-in member's own row, and the anonymous-mode control; verify by tests that the page needs no sign-in, that no project name, site, path, email or last name appears, and that anonymous mode hides the name while keeping place and number
- [x] 12.3 Name the product Hack a Track in the interface, MCP setup snippets and docs, and rebuild the landing page to explain how tracking works, what is and is not stored, and to preview the leaderboard; verify by rendering the page and checking each claim against the tracker and ingestion code

## Workflow follow-up

- Archive the change after review so the eight capability specs become the project's main specs.
