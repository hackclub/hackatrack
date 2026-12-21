# Setting up tracking

Examples use `https://hackatrack.example` for the service and `pk_your_key` for your project's write key. Both are shown filled in on your project's Setup page.

## Websites

Add one line to every page, anywhere in `<head>` or `<body>`:

```html
<script defer src="https://hackatrack.example/t.js" data-project="pk_your_key"></script>
```

That records a page visit on every page load. In single-page apps it also records one for each route change, with no extra code. The script is under 1.5 KB.

It also measures how long each page is actually on screen. Time in a background tab is not counted. The time is sent when the visitor switches away, closes the tab, or moves to another route, and it is what the dashboard's "Time on site" is built from.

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

Time spent, for clients that do not use the snippet. Send it when a screen is left or the app goes to the background:

```sh
curl -X POST https://hackatrack.example/ingest \
  -H 'content-type: application/json' \
  -d '{"key":"pk_your_key","type":"engagement","visitor":"3f9a1c0e7b2d4a58","path":"/home","seconds":45,"elapsed":45}'
```

`seconds` is how long the screen was in the foreground since you last sent an engagement event for it. `elapsed` is how long ago the page visit it belongs to was sent; it keeps the time attached to the right visit when you report it late. An engagement event is not a page visit and does not show up among custom events.

| Field | Required | Notes |
|---|---|---|
| `key` | yes | The project's write key |
| `type` | yes | `pageview`, `custom` or `engagement` |
| `visitor` | yes | 1 to 64 characters from `A-Z a-z 0-9 _ . : -`. Generate a random ID once per install, store it, and reuse it. Do not use an email or account ID |
| `name` | for `custom` | Event name, up to 100 characters |
| `path` | no | Screen or page, for example `/home` |
| `url` | no | Full page URL. If given, the path and UTM tags are taken from it |
| `referrer` | no | Full referring URL. Only its hostname is kept |
| `utm_source`, `utm_medium`, `utm_campaign` | no | |
| `timezone` | no | IANA name such as `Europe/Madrid`. Used for the country when the IP address does not resolve. It never yields a region or city |
| `props` | no | A JSON object |
| `seconds` | for `engagement` | Foreground seconds, greater than zero. At most 30 minutes is counted from one event |
| `elapsed` | no | For `engagement`: seconds since the page visit was sent. Defaults to 0; at most 24 hours is applied |

Responses: `202` accepted, `400` invalid event or sale, `401` unknown write key, `403` origin not allowed, `413` larger than 8 KB, `429` rate limited (see the `Retry-After` header).

## Reporting a sale

If your project sells something, you can send each sale and see the totals next to your traffic. Send it from your server when the payment succeeds:

```sh
curl -X POST https://hackatrack.example/ingest \
  -H 'content-type: application/json' \
  -d '{"key":"pk_your_key","type":"sale","amount":1999,"currency":"USD","id":"order-42"}'
```

| Field | Required | Notes |
|---|---|---|
| `key` | yes | The project's write key |
| `type` | yes | `sale` |
| `amount` | yes | A whole number in the currency's smallest unit: `1999` is 19.99 USD, and `1999` is also 1,999 JPY. Must be greater than zero |
| `currency` | yes | Three-letter code such as `USD`, `EUR` or `JPY` |
| `id` | no | Your own ID for the sale, up to 100 characters. A sale ID is counted once per project however many times you send it, so retries are safe. Send one whenever you can |
| `visitor` | no | The visitor ID, if you know it |

The dashboard shows the number of sales and the total for each currency, and per day. Currencies are never added together or converted.

**Reported sales are not verified.** The write key is public (see below), so anyone who has it can send a sale, just as they can send a page visit. The dashboard labels these figures "Self-reported, not verified", and they are never used on the leaderboard. For revenue that is checked against Stripe, see [stripe.md](stripe.md). A refund is not subtracted: there is no way to take a reported sale back.

Sales are kept as long as events are, and are deleted with the project.

## The write key is public

It appears in your page source and that is fine: it can only add events to your project. It cannot read anything.

To stop other websites sending events with your key, list your site's origins under Settings, Allowed origins. If the key is being abused, rotate it there and update your snippet.

Each IP address is limited to 600 events per minute by default.

## What is collected

For each event: time, type, name, page path, referring hostname, UTM source, medium and campaign, country, region (state or province), city, timezone, device class (desktop, mobile, tablet), browser, operating system, the visitor ID, any properties you send, and, for engagement events, the number of seconds the page was visible.

For each sale you report: time, amount, currency, and the sale ID and visitor ID if you sent them. Nothing about the buyer.

Never stored: IP addresses, coordinates or anything finer than the city, user-agent strings, full referring URLs, and query strings other than the three UTM tags. The IP address is used to look up a country, region and city and to apply the rate limit, then discarded.

A region or city is only ever shown by name once it has at least five visitors in the period you are looking at. Smaller places are grouped as "Other", on the dashboard and over MCP, so a town with two visitors cannot point at the two people. The CSV export is the exception: it is the raw events, so each row carries its own city. Anyone who can open a project can export it.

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

Columns, in order: `ts`, `type`, `name`, `path`, `referrer`, `utm_source`, `utm_medium`, `utm_campaign`, `country`, `timezone`, `device`, `browser`, `os`, `visitor_id`, `props`, `region`, `city`, `engaged_seconds`.

- `region` is a code such as `US-CA`, and `city` is the city's name. Both are empty for events recorded before they were collected, and when the address did not resolve that far.
- Rows of type `engagement` carry the seconds a page was on screen in `engaged_seconds`. They are not page visits: leave them out when counting those.
- The export is the raw events, so it lists the city of every event, including cities the dashboard groups as "Other".

## Sharing with the Hack Club team

New projects are shared with the Hack Club team by default, which lets Hack Club admins view the dashboard. They cannot change the project or see it at all once you turn sharing off. Sharing is mandatory if you use these metrics for a YSWS program.
