# Review notes

Implementation run of 2026-12-11.

## Verified

- `npm test`: 115 tests across 9 files pass against Postgres 17. `npm run typecheck`, `npm run lint` and `npm run build` succeed.
- Container end-to-end run (`scripts/e2e.mjs` against the image built from `Dockerfile`): 21 of 21 checks pass. It covers migrations and `/healthz`, the OAuth flow, creating a shared and an unshared project, the real snippet loaded in headless Chrome (page load, single-page route change, custom event), the HTTP API, the dashboard, CSV export, MCP totals matching the dashboard, admin grant by Slack ID, shared-only visibility for the admin and the superadmin, read-only elevated access, immediate loss of access on un-sharing and on admin removal (session and token), the change record, and project deletion.
- The example requests in `docs/setup.md` (two ingest calls and the scripted export) were run as written against the container and returned 202, 202 and 200.
- Export memory stays bounded: 3,000,000 rows exported with the Node heap capped at 96 MB (`docs/performance.md`).
- The dashboard was rendered with 1,000,000 events in range and checked by eye at desktop width.

## Not verified, and why

- **Real Hack Club Auth sign-in (tasks 1.1, 1.2, 11.2).** No OAuth client is registered yet; that has to be done from the owner's Hack Club account. The end-to-end run used `scripts/stub-oidc.mjs` in place of the provider. Scopes and claims in `docs/auth.md` come from the provider's discovery document and public source, not from an observed response. The checklist at the bottom of that file is what remains.
- **Query time under one second on a few million events (task 8.6).** Met for 7-day ranges and for most reports at 30 days; not met for overview, engagement and retention at 30 days (about 1.0 to 1.6 s on 1,000,000 events) or for any report at 90 days (1 to 4.8 s on 3,000,000 events). Numbers and options are in `docs/performance.md`. Indexes are confirmed in use.
- **MCP client setup commands (task 10.3).** The endpoint was exercised with the official MCP SDK client over HTTP, both in tests and against the container. The `claude mcp add` command and the `mcpServers` JSON shown on the tokens page and in `docs/mcp.md` were not run in those tools, to avoid changing the owner's local agent configuration.
- **MCP Inspector (task 10.1).** Not used; the SDK client stood in for it.
- **Phone-width layout.** Headless Chrome would not render narrower than 500 px, so widths below that were not looked at.

## Deviations from the design

- No `SESSION_SECRET`: sessions are random 256-bit IDs stored hashed in the database, so nothing needs signing.
- The `(project_id, visitor_id, ts)` index also includes `type`, so session queries are index-only.
- Bot filtering applies only to requests carrying an `Origin` header. Without that, documented server and native clients (curl, okhttp) would be discarded as bots.
- Navigation within the same site is stored with no referrer, and the referrer breakdown counts a visitor as "direct" only if they had no referrer at all in the range.
- The MCP endpoint accepts personal access tokens only, not browser sessions.
