# MCP access

Hack a Track exposes a read-only MCP endpoint so an AI tool can answer questions about your projects.

- Endpoint: `https://hackatrack.example/mcp` (your instance's URL plus `/mcp`)
- Transport: streamable HTTP
- Authentication: a personal access token sent as `Authorization: Bearer <token>`

## 1. Create a token

Sign in, open Tokens & MCP, name a token and create it. The value is shown once. The same page shows the commands below with your instance's URL filled in.

A token can read whatever you can see on the dashboard and can change nothing. Revoke it on the same page at any time.

## 2. Connect a client

Claude Code:

```sh
claude mcp add --transport http hack-a-track https://hackatrack.example/mcp \
  --header "Authorization: Bearer pat_your_token"
```

Cursor, VS Code, and other tools that read an `mcpServers` config:

```json
{
  "mcpServers": {
    "hack-a-track": {
      "type": "http",
      "url": "https://hackatrack.example/mcp",
      "headers": { "Authorization": "Bearer pat_your_token" }
    }
  }
}
```

Any client works if it supports streamable HTTP and a custom `Authorization` header. Clients that only support OAuth sign-in for remote servers cannot connect yet.

## Tools

All tools are read-only. Every report tool takes `project_id`, and optional `from` and `to` as inclusive UTC days in `YYYY-MM-DD` form. Without dates the range is the last 30 days.

| Tool | Returns |
|---|---|
| `list_projects` | Projects you can read, with id, name and whether each is shared |
| `get_overview` | Unique visitors, page visits, sessions |
| `get_timeseries` | Visitors and page visits per day |
| `get_breakdown` | Visitors and page visits by `dimension`: `page`, `referrer`, `utm_source`, `country`, `device`, `browser` or `os`. Optional `limit`, 1 to 100 |
| `get_custom_events` | Each custom event with occurrences and unique visitors |
| `get_retention` | Weekly cohorts by first-seen week and the share returning in each later week |
| `get_engagement` | Page visits per session, share of single-page sessions, and time on site (see below) |
| `get_geography` | Visitors and page visits by country, with each country's regions and each region's cities beneath it |
| `get_lifespan` | How many visitors came back on another day, and the average and median days between their first and last visit |
| `get_revenue` | Verified revenue read from Stripe, and sales the project reported about itself (see below) |

The numbers are the same ones the dashboard shows, because both call the same queries.

## Revenue

`get_revenue` returns two parts that are never added together.

`verified` is what Hack a Track read from the project's Stripe account, and cannot be typed in by the project. `connected` says whether an account is connected; every figure is zero when it is not. `grossUsd`, `refundedUsd`, `disputedUsd` and `netUsd` are in US cents, converted at the exchange rate on the day of each payment. `payments` counts successful payments, `unconverted` counts those left out of the dollar figures for lack of a rate, `days` gives payments and net revenue per UTC day, and `lastSyncedAt` says when Stripe was last read. See [stripe.md](stripe.md).

`reported` is the sales the project sent about itself: a count and a total per currency, in that currency's smallest unit, and per day. Nobody has checked them.

No payment ID, Stripe account ID or key is ever returned.

## Time on site

`get_engagement` returns `avgTimeOnSiteSeconds` and `medianTimeOnSiteSeconds` per session. They come from how long pages were actually on screen, which the snippet reports when a page is hidden or closed.

- `measuredShare` (0 to 1) is the share of sessions that reported it. The rest are left out of the average.
- `estimated: true` means no session in the range reported it. The two figures are then the time between each session's first and last event, which counts a one-page session as zero.
- `avgSessionSeconds` is always that first-to-last time.

## Visitor lifespan

`get_lifespan` looks at the visitors with an event in the range and returns `visitors`, `returning` (seen on more than one day), `returningShare`, `avgLifespanDays` and `medianLifespanDays`. First and last visit are taken from everything retained for the project, not only the range.

Read these as lower bounds. Recent visitors have had less time to come back, and a visitor who clears browser storage is counted as new.

## Places

`get_geography` returns countries, most visitors first:

```json
{
  "from": "2026-12-01",
  "to": "2026-12-10",
  "minVisitors": 5,
  "countries": [
    {
      "code": "DE", "name": "Germany", "visitors": 8, "pageviews": 9,
      "regions": [
        {
          "kind": "named", "code": "DE-BE", "name": "Berlin", "visitors": 6, "pageviews": 7,
          "cities": [
            { "kind": "named", "id": 2950159, "name": "Berlin", "lat": 52.5, "lon": 13.4, "visitors": 6, "pageviews": 6 }
          ]
        },
        { "kind": "other", "code": null, "name": "Other", "visitors": 2, "pageviews": 2, "cities": [] }
      ]
    }
  ]
}
```

A region or city with fewer than five visitors in the range is never named. It is counted in an entry of kind `other` under its parent. Kind `unknown` means the events carry no region or city, which is the case for everything recorded before regions and cities were collected. A visitor seen in two places is counted in both, so the parts can add up to more than the whole.

`get_overview`, `get_timeseries`, `get_breakdown` and `get_engagement` take an optional place and then return figures for that place only:

| Input | Value |
|---|---|
| `country` | Two-letter country code, such as `DE` |
| `region` | A region `code` from `get_geography`, such as `DE-BE`. Needs `country` |
| `city` | A city `id` from `get_geography`. Needs `country` |

For example, `get_overview` with `{"project_id": "...", "country": "DE", "region": "DE-BE"}` returns the totals for Berlin, with a `place` entry saying which place was used.

## Errors

- HTTP `401`: the token is missing, wrong, or revoked. Write keys (`pk_...`) are not accepted here.
- A tool error saying no project was found: the id is wrong, or the project is not visible to you. Call `list_projects`.
- A tool error about dates, dimensions or the form of a place says what was wrong and what is accepted.
- A tool error saying there are not enough visitors: the region or city has fewer than five visitors in the range, so no figures are given for it. Use its country, or a longer range.

## Admins

An admin's token reads their own projects and every project shared with the Hack Club team, the same as their dashboard. If admin access is removed, the token loses the shared projects on its next call.
