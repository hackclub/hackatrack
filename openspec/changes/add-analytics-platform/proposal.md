# Proposal

## Why

Hack Club members building sites and apps have no simple, shared way to measure where their visitors come from, what they view, and whether they come back. YSWS programs in particular need those numbers to be visible to the Hack Club team. This change introduces a lightweight, self-hosted analytics platform that a member can set up in minutes with their Hack Club account.

## What Changes

This repository has no application code yet; everything below is new.

- A single Hono (TypeScript) service backed by Postgres that hosts ingestion, the dashboard, export, and an MCP endpoint.
- Sign-in with Hack Club OAuth. The platform stores the account's subject ID, email, name, and Slack ID.
- Projects as the isolation boundary: every event, key, and query belongs to exactly one project, and a project is visible only to its owner unless shared.
- A "Share with the Hack Club team" option on project creation, on by default, with a notice that sharing is mandatory when the metrics are used for a YSWS program. The rule is not enforced by the system.
- A small tracking snippet plus a plain HTTP ingestion endpoint, authenticated by a public write-only key. Visitors are identified by a random ID kept in the browser's localStorage; native apps supply their own visitor ID.
- Collected data: page visits, custom events, referrer and UTM source, country (from IP, with browser timezone as fallback), device class, browser, and OS. Raw IP addresses and user-agent strings are never stored.
- Per-IP rate limiting on ingestion.
- Reporting: visitors, page visits, sessions, top pages, referrers, countries, devices, weekly retention cohorts, and engagement (pages per session, session length).
- CSV export of a project's raw events for a date range.
- A read-only MCP endpoint authenticated by personal access tokens, exposing the same reports as the dashboard.
- Three roles: user, admin, and superadmin. Admins see the same dashboard for every shared project. The superadmin is fixed by Slack ID in configuration and is the only one who can add or remove admins, by Slack ID.
- Raw events are deleted after 13 months (proposed default, not yet confirmed by the owner).

## Capabilities

### New Capabilities

- `user-auth`: Sign-in through Hack Club OAuth, browser sessions, and personal access tokens for programmatic access.
- `access-roles`: The user, admin, and superadmin roles, how admins are granted and revoked, and what each role can see.
- `projects`: Creating and managing projects, the sharing option and its YSWS notice, write keys, allowed origins, and project isolation.
- `event-ingestion`: The tracking snippet and ingestion endpoint, visitor identification, derived fields, privacy rules, and rate limiting.
- `analytics-reporting`: The metrics the platform computes and the dashboard that presents them.
- `data-export`: Exporting a project's raw event data.
- `mcp-access`: The MCP endpoint through which a user's agent tools read their analytics.
- `leaderboard`: The public leaderboard of members by page visits, visitors and engagement, what it must never reveal, and anonymous mode.

### Modified Capabilities

None. No specs exist yet.

## Impact

- **Code**: a new application at the repository root (service source, SQL migrations, tracking snippet, tests, setup docs).
- **Dependencies**: Node.js, Hono, a Postgres driver, an MCP server SDK, an IP-to-country database, and a test runner.
- **External systems**: Hack Club Auth (`auth.hackclub.com`) as the OIDC provider; an OAuth client must be registered there. A Postgres database must be provisioned.
- **Configuration**: OAuth client ID and secret, database URL, session secret, superadmin Slack ID, trusted-proxy setting, and rate-limit values.
- **Privacy**: the snippet stores an identifier on visitors' devices, so project owners in the EU/UK carry consent obligations; the setup docs must say so.
