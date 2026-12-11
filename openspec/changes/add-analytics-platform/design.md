# Design

## Context

The repository contains only OpenSpec and agent tooling; there is no application code, so nothing constrains the layout. Motivation and scope are in `proposal.md`; required behavior is in `specs/`.

Facts established during planning:

- Hack Club Auth publishes OIDC discovery at `https://auth.hackclub.com/.well-known/openid-configuration`. It lists the authorization, token, userinfo, and JWKS endpoints under `/oauth/`, supports the `code` response type, and authenticates clients with a client secret (`client_secret_basic` or `client_secret_post`).
- Its `claims_supported` includes `sub`, `email`, `name`, and `slack_id`. Its `scopes_supported` is `openid`, `profile`, `phone`, `birthdate`.
- Not established: which scope returns `email` and `slack_id`, whether PKCE is supported, and how a client is registered. The public docs page is a stub. Task group 1 resolves this before any auth code is written.

Decisions confirmed by the owner: localStorage visitor ID; admins see shared projects only; the YSWS sharing rule is a notice, not enforced; personal access tokens for MCP now with OAuth addable later; per-IP ingest rate limiting; server-rendered dashboard; superadmin fixed by Slack ID, admins granted by Slack ID.

Defaults proposed but not explicitly confirmed (each is isolated and cheap to change): 13-month event retention; CSV as the only export format; admin tokens reading shared projects over MCP; superadmin subject to the same shared-only visibility as admins; optional per-project origin allowlist.

## Goals / Non-Goals

**Goals:**

- One deployable process and one database. No queue, cache, or separate frontend build.
- One place where project visibility is decided, used by every read path.
- A tracking snippet small enough to load without measurable page cost (target under 2 KB minified).
- Reports computed directly from raw events, so there is no second copy of the data to keep consistent.

**Non-Goals:**

- OAuth for MCP clients, a public JSON reporting API, team or multi-owner projects, real-time views, funnels, alerts, and email reports.
- Cross-device or cross-origin visitor stitching, and an `identify()` call tying visitors to the project's own user IDs.
- Enforcing the YSWS sharing rule.
- Choosing a hosting provider. The service ships as a container image and needs only a Postgres URL.

## Decisions

### 1. Single Hono service on Node, with route groups per audience

```
/t.js              tracking snippet (static, cacheable)
/ingest            write key only, CORS open, rate limited
/auth/*            OAuth start, callback, sign out
/                  dashboard pages (session)
/projects/:id/...  dashboard, settings, export (session or token for export)
/admin/*           shared-project list (admin), admin management (superadmin)
/mcp               MCP endpoint (token)
```

Node rather than Bun or an edge runtime because the IP-to-country lookup reads a local database file and the Postgres driver holds a connection pool; both want a long-lived process. Alternative considered: separate ingest and dashboard services. Rejected as premature; the route groups share no state beyond the pool, so splitting later is mechanical.

### 2. Postgres via `postgres` (postgres.js) and plain SQL migrations

Reports are aggregate SQL with window functions, which an ORM obscures more than it helps. Migrations are numbered `.sql` files applied by a small runner at startup. Alternatives: Drizzle or Kysely. Either adds a schema layer for a database with six tables; revisit if the schema grows.

### 3. Data model

```
users          id, oauth_sub (unique), email, name, slack_id (nullable), created_at
sessions       id (random), user_id, expires_at
access_tokens  id, user_id, name, token_hash (unique), created_at, last_used_at, revoked_at
admins         slack_id (pk), added_by_user_id, added_at
admin_changes  id, action (add|remove), slack_id, actor_user_id, at
projects       id (uuid), owner_id, name, shared (default true), write_key (unique),
               allowed_origins (text[]), created_at      unique (owner_id, name)
events         project_id, ts, type (pageview|custom), name, path, referrer_host,
               utm_source, utm_medium, utm_campaign, country, timezone,
               device, browser, os, visitor_id, props (jsonb)
```

`events` is range-partitioned by month on `ts`, with indexes on `(project_id, ts)` and `(project_id, visitor_id, ts)`. Monthly partitions make retention a `DROP PARTITION` instead of a large delete. Deleting a project deletes its events by `project_id`.

Alternative considered: a pre-aggregated daily rollup table. Rejected for now because unique-visitor and retention counts cannot be summed from daily rollups, so raw events are needed anyway. Add rollups only if dashboard queries become slow.

### 4. One visibility function for every read path

```
resolveProject(viewer, projectId) -> project | null

  visible when  project.owner_id == viewer.id
            or  (viewer.isAdmin and project.shared)
```

`viewer.isAdmin` is true for admins and the superadmin. Dashboard routes, export, and MCP tools all call `resolveProject` and treat `null` as 404, so an invisible project is indistinguishable from a missing one. Report functions accept only a resolved project, never a raw ID, which makes it a type error to query without the check. Mutating routes use a separate `resolveOwnedProject` that ignores admin status, which is what makes elevated access read-only.

Alternative considered: Postgres row-level security. It is a sound second layer but needs a per-request role or session variable on pooled connections; deferred until there is more than one code path that writes SQL against `events`.

### 5. Roles resolved per request from Slack ID

On each authenticated request the viewer is loaded and `role` computed: superadmin if `slack_id == SUPERADMIN_SLACK_ID`, admin if `slack_id` is in `admins`, else user. Nothing role-related is stored in the session or token, so removal is effective on the next request. The `admins` lookup is one primary-key read; cache it in process for a few seconds only if it shows up in profiles.

Adding an admin inserts into `admins` and `admin_changes` in one transaction. The superadmin Slack ID is rejected by the add and remove handlers.

### 6. Auth: OIDC code flow, server-side sessions, hashed tokens

- Sign-in uses the discovery document, authorization-code flow with `state`, and the client secret at the token endpoint. Use PKCE as well if task group 1 confirms support.
- Users are upserted on `oauth_sub`; `email`, `name`, and `slack_id` are overwritten each sign-in.
- Sessions are rows in `sessions`, referenced by a random ID in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie. State-changing dashboard requests also check the `Origin` header.
- Personal access tokens are 32 random bytes with a recognisable prefix, shown once, stored as a SHA-256 hash. One middleware turns either a session cookie or a bearer token into the same `viewer` object. Adding OAuth for MCP later means adding a third resolver to that middleware; routes and tools do not change.

Alternative considered: stateless JWT sessions. Rejected because sign-out and admin removal need server-side revocation.

### 7. Ingestion path

```
POST /ingest
  -> rate limit by client IP            (429 if over)
  -> parse body, cap at 8 KB            (400 if invalid)
  -> look up project by write key       (in-process cache, short TTL)
  -> check Origin against allowlist     (if list non-empty and Origin present)
  -> drop if user-agent is a known bot  (still respond 202)
  -> derive country, device, browser, os, referrer host, UTM fields
  -> insert one row; respond 202
```

- The snippet sends with `navigator.sendBeacon` and a `text/plain` body, which avoids a CORS preflight on every page view.
- Country comes from a local GeoLite2 country database. If the lookup fails, a bundled timezone-to-country table is used. The IP is held only in memory for the rate limiter and the lookup.
- The client IP is read from the socket, or from the forwarded header only when `TRUSTED_PROXY` is set. Getting this wrong would rate-limit every visitor as one address, so it is an explicit setting with a startup log line stating which source is in use.
- Rate limiting is an in-memory fixed window per IP, default 600 events per minute, configurable. In-memory is acceptable because there is one process; the limiter sits behind an interface so a shared store can replace it if the service is ever scaled out.
- Inserts are single-row for now. If write volume demands it, buffer and flush in batches; the handler already responds 202 without returning data, so this needs no contract change.

### 8. Tracking snippet

A hand-written script with no dependencies, served at `/t.js` with long cache headers. It reads the write key from its own script tag's `data-project` attribute, keeps the visitor ID under one localStorage key, sends a page visit on load, patches `history.pushState` and listens for `popstate` for single-page apps, and exposes one global function for custom events. Timezone comes from `Intl.DateTimeFormat().resolvedOptions().timeZone`. If localStorage throws, it uses an in-memory ID for that page load.

### 9. Reporting as SQL over raw events

Each report is one function taking a resolved project and a date range. Sessions are derived at query time with `lag(ts)` per visitor and a 30-minute gap. Retention finds each visitor's first-seen week across the retention window, then counts distinct visitors per cohort per week offset. The dashboard and MCP tools call the same functions, which is what guarantees matching numbers.

Alternative considered: assigning a session ID in the snippet. Rejected because native clients would have to reimplement it and sessions would differ by client.

### 10. Dashboard rendered on the server with Hono JSX

Pages are server-rendered HTML with a single stylesheet. Charts are inline SVG generated on the server, so there is no client framework, bundler, or chart library. Date range changes are ordinary links with query parameters.

### 11. Export as a streamed CSV

`GET /projects/:id/export.csv?from=&to=` reads events through a database cursor and writes CSV rows to the response stream as they arrive, so memory use is independent of export size. `props` is written as a JSON string in one column.

### 12. MCP over streamable HTTP, stateless

The endpoint uses the official MCP TypeScript SDK with the streamable HTTP transport in stateless mode, mounted in the Hono app behind the shared auth middleware. Tools: `list_projects`, `get_overview`, `get_timeseries`, `get_breakdown`, `get_custom_events`, `get_retention`, `get_engagement`. Each takes a project ID and date range, validates input with a schema, and calls the reporting functions. Stateless mode keeps the endpoint compatible with clients that only send a bearer header and avoids server-side session storage. The exact Hono mounting approach for the SDK version in use is confirmed in task group 10 against the SDK documentation.

### 13. Testing

Vitest, with integration tests running against a real Postgres started by Docker Compose. The visibility function, role resolution, ingestion derivation, and each report get direct tests with seeded events, because those are where a wrong answer is silent.

## Risks / Trade-offs

- [The app may not be granted `slack_id` or `email` by Hack Club Auth] → Task group 1 registers the client and inspects a real userinfo response before auth is built. If `slack_id` is unavailable, admin designation cannot work as specified; stop and return to the owner rather than substituting email.
- [localStorage identifier triggers consent rules in the EU/UK, and many end users are minors] → No IP or user-agent is stored, the ID is random and per-origin, and the setup docs state the owner's obligation plainly.
- [Shared school networks hit the per-IP rate limit] → Generous default, configurable, and 429 responses are counted per project in logs so a too-low limit is noticeable.
- [Per-IP limiting does not stop forged events sent from many addresses with a public write key] → Origin allowlist raises the bar for browsers; key rotation is the recovery path. Accepted for this audience.
- [Query-time sessions and retention get slow as events grow] → Partitioning and the two indexes cover expected volume; rollup tables are the planned next step and do not change any spec.
- [In-memory rate limiter and write-key cache assume one process] → Both sit behind small interfaces. Documented as a single-instance deployment.
- [Admins can read other people's analytics] → Access is read-only, limited to shared projects, revocable instantly, and every grant is recorded.
- [GeoLite2 database goes stale or is missing at startup] → Timezone fallback keeps country populated; startup logs a warning if the file is absent.

## Migration Plan

Greenfield, so there is nothing to migrate. Deployment: provision Postgres, register the OAuth client, set configuration, start the container (migrations run at startup). Rollback is redeploying the previous image; migrations in this change only create tables.

## Open Questions

- Retention length, currently 13 months. It is a single configuration value.
- Whether to offer NDJSON alongside CSV. Additive if wanted.
- Hosting target and domain name.
