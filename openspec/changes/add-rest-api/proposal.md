# Proposal

## Why

YSWS programs and members' own tools need to read Hack a Track numbers from code: a program's backend has to confirm a participant's traffic, and a member may want their own figures in a script or site. Today the only programmatic channel is MCP, which is built for AI agents, not for a plain HTTP client. The original platform design listed a JSON API as out of scope; this change brings it in.

## What Changes

- Add a versioned, read-only JSON API under `/api/v1`, authenticated with a personal access token sent as a Bearer token.
- `getAllProjects`: list the projects of one user, named by their Hack Club Auth ID (the OAuth subject identifier).
- `getProjectById`: read one project of that user, with its reports for a date range.
- Access follows the existing visibility rule. The caller is whoever owns the token; the user ID in the request is the account being asked about:
  - the token's owner asking about themselves gets all of their projects;
  - an admin's token asking about someone else gets only that person's projects shared with Hack Club;
  - anything else gets an empty list or not-found, indistinguishable from a user or project that does not exist.
- `getProjectById` returns not-found when the project does not belong to the named user, so a program can confirm that a project is really the participant's.
- Publish documentation: a public docs page and a machine-readable OpenAPI description.
- Show each user their own ID on the tokens page.
- Limit request rate per token.

Decided with the owner: the two operations, Bearer authentication, the Hack Club Auth ID as the user identifier, and the access rule above.

Assumed, and cheap to change: existing personal access tokens are the API keys (an admin key is an admin's token); `getProjectById` returns the project's reports as well as its details; `getAllProjects` returns details plus headline totals; responses never include write keys, email addresses, or Slack IDs.

Out of scope: any endpoint that changes data, keys not tied to a person (service keys), and OAuth for API clients.

## Capabilities

### New Capabilities

- `rest-api`: the read-only JSON API for projects and their reports, its access rules, rate limiting, and published documentation.

### Modified Capabilities

None. The API reuses `user-auth` tokens and the `access-roles` visibility rule without changing either.

## Impact

- **Code**: new `src/routes/api.ts` mounted in `src/app.ts`; a new owner-scoped listing in `src/projects.ts`; the dashboard's report loading in `src/routes/reports.tsx` is extracted so the API and dashboard call the same function; `src/views/pages.tsx` (tokens page, docs page).
- **APIs**: new public surface at `/api/v1/*`, `/api/v1/openapi.json`, and `/docs/api`.
- **Dependencies**: none expected; request and response schemas use the `zod` package already present.
- **Operations**: the per-token rate limiter is in memory, consistent with the single-instance deployment.
- **Ordering**: independent of the other open changes. Reports added by `add-geo-and-time-analytics` and `add-revenue-tracking` appear in the API through the shared report loader when those changes land.
- **External check**: the access model for YSWS programs depends on Hack Club Auth issuing the same subject identifier for a person to every OAuth client. This must be confirmed before programs are told to use it.
