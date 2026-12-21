# API

A read-only JSON API for reading a user's projects and their analytics. The full reference is served by the app itself and is generated from the same schemas the routes use, so it cannot drift:

- Human-readable: `https://hackatrack.example/docs/api` (public, no sign-in)
- Machine-readable: `https://hackatrack.example/api/v1/openapi.json` (OpenAPI 3.1)

This page covers what the reference does not: how it fits together and how to operate it.

## Operations

| Operation | Request |
|---|---|
| `getAllProjects` | `GET /api/v1/users/{userId}/projects` |
| `getProjectById` | `GET /api/v1/users/{userId}/projects/{projectId}` |

Both take optional `from` and `to` (inclusive UTC days, default the last 30 days). `getProjectById` also takes `include`, a comma-separated list of report names.

```sh
curl 'https://hackatrack.example/api/v1/users/ident!abc123/projects?from=2026-12-01&to=2026-12-10' \
  -H 'Authorization: Bearer pat_your_token'
```

Use single quotes around the address: a Hack Club Auth ID contains `!`, which most shells expand inside double quotes.

## Who can read what

Every request needs a personal access token (Tokens & MCP on the dashboard) as a Bearer token. The token decides who the caller is. `userId` is the Hack Club Auth ID of the user being asked about and only says whose projects to look at.

| Caller | Asking about | Gets |
|---|---|---|
| Any user | Their own ID | All their projects, shared or not |
| Admin or superadmin | Someone else's ID | That person's projects shared with the Hack Club team |
| Anyone else | Someone else's ID | Nothing: an empty list, or `404` for a project |

`getProjectById` answers `404` with one fixed body when the project does not exist, when the caller may not see it, and when it belongs to a different user than the one in the address. A YSWS backend can therefore check "does this project belong to this participant, and is it shared with us" in one request.

Access is evaluated on every request. Removing an admin or turning sharing off takes effect on the next call.

## Revenue

`getProjectById` includes a `revenue` report, by default or with `include=revenue`. It follows the same rule as every other report: the owner always gets it, and an admin's token gets it only while the owner shares the project. There is no separate switch for revenue.

- `verified` is what Hack a Track read from the owner's connected Stripe account: `connected`, `grossUsd`, `refundedUsd`, `disputedUsd` and `netUsd` in US cents, `payments`, `unconverted`, per-day figures, and `lastSyncedAt`. A project cannot type these in. See [stripe.md](stripe.md).
- `reported` is sales the project reported about itself. Nobody has checked them.

`getAllProjects` gives each project's headline verified figures as `revenue`: `connected`, `netUsd`, `payments` and `lastSyncedAt`. It leaves out reported sales.

No Stripe key, account ID or payment ID is ever returned.

## For a YSWS program

1. An admin creates a token under Tokens & MCP. It reads every shared project, so treat it like a password and keep it on the server.
2. Ask each participant for their Hack Club Auth ID (shown on their Tokens & MCP page) and their project ID, and tell them to turn sharing on.
3. Call `getProjectById` with both. A `404` means the project is not theirs or not shared.

The token belongs to the admin who created it. It stops reading other people's projects when that person stops being an admin.

**Before relying on this:** the user ID is the `sub` that Hack Club Auth gave this app. Whether another app registered with Hack Club Auth sees the same `sub` for the same person is not yet confirmed. See "To confirm with a real client" in [auth.md](auth.md). Until it is, a program should take the ID from the participant's Tokens & MCP page rather than from its own sign-in.

## Limits and settings

Each token may send `API_RATE_LIMIT_PER_MINUTE` requests a minute (default 120). Past that the API answers `429` with `Retry-After`. The counter is held in memory, like the ingest limiter, so it assumes a single instance and resets on restart.

Responses are built field by field and never contain write keys, email addresses, Slack IDs or tokens. Reports are the dashboard's: both go through `loadReports` in `src/report-loader.ts`, and a region or city is only named with at least `GEO_MIN_VISITORS` visitors.

## Adding to it

- A new report: add it to `LOADERS` in `src/report-loader.ts` and give it a schema in `REPORT_SCHEMAS` in `src/api/schema.ts` (the build fails without one). It then appears on the dashboard data, in `include`, in the OpenAPI document and on the docs page.
- A new operation: add it to `OPERATIONS` in `src/api/openapi.ts` and a handler of the same name in `src/routes/api.ts` (startup fails without one).
