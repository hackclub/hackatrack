# Review notes

Implementation run of 2026-12-17.

## Verified

- `npm test`: 214 tests across 13 files pass against Postgres 17, 28 of them in `test/api.test.ts`. `npm run typecheck`, `npm run lint` and `npm run build` succeed.
- Removing the owner match from `getProjectById`, and removing the visibility rule from `listProjectsOf`, each made the access tests fail (1 and 7 failures). Both were restored.
- Container run (image built from `Dockerfile`, a scratch database), 25 of 25 checks pass:
  - an ordinary user creates a token on the tokens page, creates a shared and an unshared project, sends three events, and reads both projects back with their totals;
  - the same admin token gets not-found before its owner is made an admin;
  - after the superadmin adds the admin: the participant's list holds the shared project only, the shared project reads with 3 visitors (the dashboard shows the same), the unshared project and the shared project under a mismatched user ID both return the same body as a project that does not exist;
  - no write key, email address or Slack ID in the responses;
  - turning sharing off, and later removing the admin, each give not-found on the next request, and the owner still reads the project;
  - no token, a session cookie alone, and `POST` are rejected with 401, 401 and 405.
- Both documented curl examples were run as written against the container, with real IDs substituted, and returned 200. Both real responses validate against the published schemas.
- Rate-limit setting: the container starts without `API_RATE_LIMIT_PER_MINUTE` (limit 120). Started with it set to 3, five requests returned 200, 200, 200, 429, 429 with `Retry-After: 50`, and the docs page stated the limit as 3.
- Copy control: in headless Chrome the Copy button on the tokens page put the user's Hack Club Auth ID on the clipboard, and the API accepted that value.
- `/docs/api` and the tokens page were looked at in light and dark mode at desktop width.

## Not verified, and why

- **The user identifier across OAuth clients (task 1.1).** It needs the same Hack Club account signed in through two registered OAuth clients, which has to be done from the owner's account. The task says to stop if the identifiers differ; implementation went ahead without the result because nothing in the code depends on the answer, but the answer decides whether a YSWS site can use the ID from its own sign-in. `docs/auth.md` lists the check and `docs/api.md` tells programs to take the ID from the participant's tokens page until it is done. Do not announce the API to programs before this.
- **Real Hack Club Auth sign-in in the container run.** Sessions were created in the database; every later step went through the container over HTTP. This change does not touch sign-in.

## Deviations from the design

- Reports added by `add-geo-and-time-analytics` are part of the loader, so `include` also accepts `geography` and `lifespan`, and `breakdowns` has no `country` entry (countries are in `geography`).
- A fifth error code, `405 method_not_allowed`, covers the read-only requirement. The design listed four.
- The rate limiter needs the token's ID, so `userForToken` now returns it and `Viewer` carries an optional `tokenId`. `Viewer` also carries the user's own `sub`, which the tokens page shows.
- Documented curl examples use single quotes: a Hack Club Auth ID contains `!`, which interactive shells expand inside double quotes.
- The list response echoes the requested ID in `user.id`, so the bodies for an unknown user and for a user whose projects the caller may not see are identical except for that echoed value.
