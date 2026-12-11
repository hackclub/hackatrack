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
| `get_engagement` | Page visits per session, average session length, share of single-page sessions |

The numbers are the same ones the dashboard shows, because both call the same queries.

## Errors

- HTTP `401`: the token is missing, wrong, or revoked. Write keys (`pk_...`) are not accepted here.
- A tool error saying no project was found: the id is wrong, or the project is not visible to you. Call `list_projects`.
- A tool error about dates or dimensions says what was wrong and what is accepted.

## Admins

An admin's token reads their own projects and every project shared with the Hack Club team, the same as their dashboard. If admin access is removed, the token loses the shared projects on its next call.
