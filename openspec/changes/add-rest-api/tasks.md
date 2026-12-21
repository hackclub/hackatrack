# Tasks

## 1. Confirm the user identifier

- [ ] 1.1 Sign the same Hack Club account in through two different registered OAuth clients and compare the `sub` values; record the result in `docs/auth.md`. Verify the doc states whether the identifier is the same across clients. If it differs, stop and raise it with the owner before continuing

## 2. Access and report loading

- [x] 2.1 Add `ownerSub` to the project columns and implement `listProjectsOf(sql, viewer, ownerSub)` in `src/projects.ts` with the existing visibility predicate plus the owner filter; verify by a table-driven test covering owner, other user, admin, and superadmin against shared and unshared projects, and an unknown subject returning an empty list
- [x] 2.2 Extract the dashboard's report assembly into `loadReports(sql, project, range, sections)` and have the dashboard route call it; verify the existing dashboard tests pass unchanged and a new test shows a subset of sections runs only those reports

## 3. API routes

- [x] 3.1 Add `src/routes/api.ts` mounted at `/api/v1`, token-only, with the JSON error format and the fixed not-found body; verify by tests that no token, a revoked token, a write key, and a session cookie alone each return 401, and that non-GET methods are rejected
- [x] 3.2 Implement `getAllProjects` with date range parsing and per-project totals; verify by tests for the caller's own list, an admin listing another user's shared projects only, a non-admin asking about someone else, an unknown user, and identical bodies for the last two
- [x] 3.3 Implement `getProjectById` with the owner match, date range, and `include`; verify by tests for owner, admin on shared, admin on unshared, a visible project under the wrong user ID, a non-admin on another user's project, an unknown report name, and a range before retention
- [x] 3.4 Build responses by explicit field mapping; verify by a test that no response body from either operation contains a write key, an email address, or a Slack ID present in the seeded data
- [x] 3.5 Verify per-request evaluation by tests that a removed admin's token and a project whose sharing was just turned off both yield not-found on the next request
- [x] 3.6 Verify parity by a test that the API's totals for a seeded project and range equal the report functions' output used by the dashboard

## 4. Rate limiting

- [x] 4.1 Add a per-token limiter instance with a configurable limit (default 120 per minute) and the 429 response with `Retry-After`; verify by tests that the limit triggers, resets after the window, does not affect another token, and that unauthenticated requests do not consume an allowance
- [x] 4.2 Add the setting to the config loader, `.env.example`, and the README; verify the service starts with the setting absent and with it set

## 5. Documentation

- [x] 5.1 Declare zod schemas for both operations' parameters and responses and assemble the OpenAPI 3.1 document served at `/api/v1/openapi.json`; verify by tests that each operation's real response validates against its published schema and that every `/api/v1` route appears in the document
- [x] 5.2 Build the public `/docs/api` page from the same document: authentication, the access rules, both operations, errors, rate limits, and a curl example each; verify by a test that the page renders without sign-in and names both operations, and by running each documented example against a local instance
- [x] 5.3 Show the user's Hack Club Auth ID with a copy control on the tokens page and link to the docs from the tokens page and navigation; verify by a rendering test and manually that copying yields the ID the API accepts

## 6. Integration check

- [x] 6.1 Against a running container: create a token as an ordinary user and read own projects; as an admin, list a participant's projects and read a shared one; confirm an unshared one and a mismatched user ID return not-found; remove the admin and confirm access is gone. Verify each step and record the outcome in the change's review notes

## Workflow follow-up

- Archive this change after review so `rest-api` becomes a main spec.
- Tell YSWS program owners about the API only after task 1.1 confirms the identifier is shared across clients.
