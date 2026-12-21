# Design

## Context

Motivation and scope are in `proposal.md`; required behavior is in `specs/rest-api/spec.md`.

Observed in the code:

- `src/auth/viewer.ts::authenticate` already turns a Bearer personal access token into a `Viewer` with a role computed per request. `requireViewer` returns 401 JSON with a `WWW-Authenticate` header. `src/routes/mcp.ts` additionally refuses viewers that arrived by session cookie, so a cross-site browser request cannot use it.
- `src/projects.ts::resolveProject` is the single visibility rule (owner, or admin when shared) and returns a branded `VisibleProject`, the only type report functions accept. `listVisibleProjects` applies the same rule to a list.
- Users are stored with a unique `oauth_sub`. Nothing reads a user by it outside sign-in.
- `src/ingest/ratelimit.ts` provides an in-memory fixed-window limiter behind an interface (`hit(key)` returning `allowed` and `retryAfterSeconds`).
- `zod` validates input in `src/routes/ingest.ts` and `src/routes/mcp.ts`.

## Goals / Non-Goals

**Goals:**

- No new authorization logic: the API composes `authenticate` and the existing visibility rule.
- The API cannot return a figure the dashboard would not, because both call one report loader.
- The documentation cannot drift from the routes, because both are generated from the same schemas.

**Non-Goals:**

- Write endpoints, pagination, webhooks, service keys, and browser (CORS) access.
- A client library.

## Decisions

### 1. Routes

```
GET /api/v1/users/{userId}/projects                    getAllProjects
GET /api/v1/users/{userId}/projects/{projectId}        getProjectById
GET /api/v1/openapi.json                               machine-readable description (public)
GET /docs/api                                          documentation page (public)

query:  from, to        YYYY-MM-DD, UTC, inclusive; default last 30 days
        include         getProjectById only; comma-separated report names; default all
```

`userId` is the Hack Club Auth subject identifier, URL-encoded. Putting the user in the path makes the "whose projects" question explicit in every request and keeps the two operations symmetrical.

Alternative considered: `GET /api/v1/projects/{projectId}` with the user as an optional query parameter. Rejected: the owner asked for the user ID to be required, and a required ownership assertion is what lets a YSWS backend reject a project ID that belongs to a different participant.

### 2. Authorization is the existing rule plus an owner match

```
viewer  = authenticate(token)                      identity and role: from the token only
target  = userId from the path                     whose projects: from the request only

list:   projects where owner.oauth_sub = target
                   and (owner_id = viewer.id or (viewer.isAdmin and shared))

get:    project = resolveProject(viewer, projectId)
        404 unless project and project.ownerSub = target
```

`ownerSub` is added to the columns `src/projects.ts` selects, and a new `listProjectsOf(sql, viewer, ownerSub)` carries the same predicate as `listVisibleProjects` with the owner filter added. Both return `VisibleProject`, so the report functions accept them unchanged.

`userId` is never used to decide who the caller is. A test asserts that a non-admin token cannot read another user's project by supplying that user's ID.

The route group refuses viewers with `via !== "token"`, as `/mcp` does.

### 3. Uniform "nothing here" responses

- List: `200` with `{"projects": []}` for an unknown user, a user with no projects, and a user whose projects the caller may not see.
- Get: `404` with one fixed body for a missing project, an invisible project, a malformed ID, and an owner mismatch.

The responses carry no timing-sensitive branch beyond the single query each already needs.

### 4. One report loader for the dashboard and the API

The dashboard route currently assembles `DashboardData` by calling each report function. That assembly moves to a `loadReports(sql, project, range, sections)` function. The dashboard calls it with every section; the API calls it with the sections named in `include`. Section names are the keys of the returned object (`overview`, `timeseries`, `breakdowns`, `customEvents`, `retention`, `engagement`, and, from the geography and time change, `geography` and `lifespan`), so a report added to the loader by a later change appears in the API, its `include` list, and its documentation without touching the route.

The list operation calls `getOverview` per project for the headline totals. A user's project count is small; if that stops being true, one grouped query replaces the loop without changing the response.

### 5. Response shape

```
getAllProjects  -> { user: { id }, range: { from, to },
                     projects: [ { id, name, shared, createdAt,
                                   totals: { visitors, pageviews, sessions } } ] }

getProjectById  -> { project: { id, name, shared, createdAt, owner: { id, name } },
                     range: { from, to },
                     reports: { overview, timeseries, breakdowns, … } }

errors          -> { error: { code, message } }
                   400 invalid_request · 401 unauthenticated · 404 not_found
                   405 method_not_allowed · 429 rate_limited
```

Field names are camelCase, matching what the report functions already return, so the same objects serve the dashboard, MCP, and the API. Responses are built by explicit mapping from `Project`, never by spreading it, so `writeKey` and `ownerEmail` cannot leak by accident; a test asserts neither string appears in any response.

### 6. Schemas drive validation and documentation

Each route declares zod schemas for its parameters and its response. The OpenAPI 3.1 document is assembled once at startup from those schemas (converted to JSON Schema) plus hand-written descriptions and examples. `/docs/api` is a server-rendered Hono JSX page built from that same document, in the existing layout, with a curl example per operation.

A test calls each operation and validates the response against the published schema, and another asserts every `/api/v1` route appears in the document.

Alternative considered: a hosted or CDN-loaded API docs viewer. Rejected: the app has no client bundle and loads nothing from third parties today.

Alternative considered: a framework OpenAPI integration that wraps route definitions. Deferred: for two routes it adds a dependency and a second way to define routes; revisit if the API grows.

### 7. Rate limiting per token

A second instance of the existing limiter, keyed by the access token's ID, default 120 requests per minute, configurable. Over the limit returns `429` with `Retry-After`. Unauthenticated requests are rejected before the limiter and do not consume any token's allowance.

### 8. Tokens page

The tokens page gains the user's Hack Club Auth ID with a copy control and a link to `/docs/api`.

## Risks / Trade-offs

- [Hack Club Auth may issue a different subject identifier per OAuth client, so a YSWS site's ID for a person would not match ours] → Confirm against a second registered client before announcing the API to programs. If identifiers are per client, stop and return to the owner; the fallback is addressing users by Slack ID, which changes the spec.
- [An admin's token is a broad read credential for every shared project] → It is the same access that token already has through MCP and export; revocation and admin removal take effect on the next request, and rate limiting bounds bulk reads.
- [A key tied to one person stops working when that person loses admin] → Intended for now; service keys are a later change if programs need them.
- [Requesting all reports runs about a dozen queries] → `include` lets callers ask for less, and the per-token limit bounds load.
- [User IDs appear in URLs and therefore in access logs] → They are opaque identifiers, not secrets; tokens travel only in the header.
- [The in-memory limiter assumes one process] → Same assumption as ingest; documented single-instance deployment.

## Migration Plan

Additive: new routes, no schema change. Deploy, then publish the docs link. Rollback is redeploying the previous image.

## Open Questions

- The default rate limit (120 per minute) is a guess until there is real usage; it is one configuration value.
