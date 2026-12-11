# Setting up tracking

Examples use `https://hackatrack.example` for the service and `pk_your_key` for your project's write key. Both are shown filled in on your project's Setup page.

## Websites

Add one line to every page, anywhere in `<head>` or `<body>`:

```html
<script defer src="https://hackatrack.example/t.js" data-project="pk_your_key"></script>
```

That records a page visit on every page load. In single-page apps it also records one for each route change, with no extra code. The script is under 1 KB.

### Custom events

```js
analytics.track("signup");
analytics.track("purchase", { plan: "pro", seats: 3 });
```

The second argument is optional and can be any small JSON object.

## Apps and anything that is not a browser

Send events over HTTP. No authentication beyond the write key.

```sh
curl -X POST https://hackatrack.example/ingest \
  -H 'content-type: application/json' \
  -d '{"key":"pk_your_key","type":"pageview","visitor":"3f9a1c0e7b2d4a58","path":"/home"}'
```

A custom event:

```sh
curl -X POST https://hackatrack.example/ingest \
  -H 'content-type: application/json' \
  -d '{"key":"pk_your_key","type":"custom","name":"signup","visitor":"3f9a1c0e7b2d4a58","props":{"plan":"free"}}'
```

| Field | Required | Notes |
|---|---|---|
| `key` | yes | The project's write key |
| `type` | yes | `pageview` or `custom` |
| `visitor` | yes | 1 to 64 characters from `A-Z a-z 0-9 _ . : -`. Generate a random ID once per install, store it, and reuse it. Do not use an email or account ID |
| `name` | for `custom` | Event name, up to 100 characters |
| `path` | no | Screen or page, for example `/home` |
| `url` | no | Full page URL. If given, the path and UTM tags are taken from it |
| `referrer` | no | Full referring URL. Only its hostname is kept |
| `utm_source`, `utm_medium`, `utm_campaign` | no | |
| `timezone` | no | IANA name such as `Europe/Madrid`. Used for the country when the IP address does not resolve |
| `props` | no | A JSON object |

Responses: `202` accepted, `400` invalid event, `401` unknown write key, `403` origin not allowed, `413` larger than 8 KB, `429` rate limited (see the `Retry-After` header).

## The write key is public

It appears in your page source and that is fine: it can only add events to your project. It cannot read anything.

To stop other websites sending events with your key, list your site's origins under Settings, Allowed origins. If the key is being abused, rotate it there and update your snippet.

Each IP address is limited to 600 events per minute by default.

## What is collected

For each event: time, type, name, page path, referring hostname, UTM source, medium and campaign, country, timezone, device class (desktop, mobile, tablet), browser, operating system, the visitor ID, and any properties you send.

Never stored: IP addresses, user-agent strings, full referring URLs, and query strings other than the three UTM tags. The IP address is used to look up a country and to apply the rate limit, then discarded.

Events are deleted after 13 months.

## Consent

The snippet stores a random ID in your visitor's browser (`localStorage`, key `_av`) so that return visits can be recognised. It contains nothing about the person or their device and is not shared across sites.

In the EU, the UK, and some other places, storing an identifier on someone's device needs their consent first, even when it is random. That obligation is yours as the site owner. If it applies to you, load the script only after the visitor agrees. Many Hack Club visitors are under 18, which makes this more important, not less.

## Exporting your data

On the dashboard, choose a date range and click Export CSV. From a script, use a personal access token (create one under Tokens & MCP):

```sh
curl -H "Authorization: Bearer pat_your_token" \
  "https://hackatrack.example/projects/<project-id>/export.csv?from=2026-11-01&to=2026-11-30" \
  -o events.csv
```

`from` and `to` are inclusive UTC days. Leave both out to export everything retained. The file has one row per event with every stored field; `props` is a JSON string.

## Sharing with the Hack Club team

New projects are shared with the Hack Club team by default, which lets Hack Club admins view the dashboard. They cannot change the project or see it at all once you turn sharing off. Sharing is mandatory if you use these metrics for a YSWS program.
