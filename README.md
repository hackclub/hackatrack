# Hack a Track

Hack a Track is lightweight analytics for Hack Club projects. Members sign in with Hack Club, create a project, paste one script tag, and see where visitors come from, what they view, and whether they come back.

One Node process (Hono) and one Postgres database. No queue, cache, or frontend build.

- [Setting up tracking](docs/setup.md): the snippet, custom events, the HTTP API, what is collected
- [MCP access](docs/mcp.md): reading your data from AI tools
- [Leaderboard](docs/leaderboard.md): the public leaderboard and anonymous mode
- [Roles and admins](docs/admin.md)
- [Hack Club Auth details](docs/auth.md)
- [Query performance](docs/performance.md)

## Run locally

```sh
npm install
npm run db:up            # Postgres on localhost:54329 via Docker Compose
cp .env.example .env     # then fill in the blanks
npm run dev
```

`npm test` runs the suite against the same Postgres, in a separate `analytics_test` database it recreates each run.

## Configuration

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | yes | | Postgres connection string |
| `BASE_URL` | yes | | Public URL of the service, no trailing slash. The OAuth redirect URI is `BASE_URL/auth/callback` |
| `HCA_CLIENT_ID`, `HCA_CLIENT_SECRET` | yes | | Hack Club Auth OAuth client. See [docs/auth.md](docs/auth.md) |
| `SUPERADMIN_SLACK_ID` | yes | | Slack ID of the one superadmin |
| `PORT` | no | `3000` | Port to listen on |
| `HCA_ISSUER` | no | `https://auth.hackclub.com` | OIDC issuer |
| `TRUSTED_PROXY` | no | `false` | Set to `true` behind a reverse proxy that sets `X-Forwarded-For` |
| `RATE_LIMIT_PER_MINUTE` | no | `600` | Events accepted per IP address per minute |
| `RETENTION_MONTHS` | no | `13` | Months of raw events kept |
| `GEOIP_DB_PATH` | no | | Path to a GeoLite2 Country `.mmdb` file |

The service exits with a message naming every missing or invalid variable.

### `TRUSTED_PROXY` matters

Rate limiting and country lookup both use the sender's IP address. Directly exposed, the service reads it from the socket. Behind a reverse proxy every request arrives from the proxy's address, so without `TRUSTED_PROXY=true` all visitors share one rate limit and one country. With it, the service uses the last `X-Forwarded-For` entry, which is the one your proxy appended. Do not enable it when the service is directly reachable, or clients can forge their address. The startup log states which source is in use.

### Country lookup

Download the free GeoLite2 Country database from MaxMind (an account is required) and point `GEOIP_DB_PATH` at the `.mmdb` file. Without it the service still runs and takes the country from each visitor's browser timezone, which is less accurate and absent for clients that do not send one. IP addresses are used for the lookup and the rate limit and are never stored.

## Deploy

```sh
docker build -t hack-a-track .
docker run -p 3000:3000 --env-file .env hack-a-track
```

Migrations run at startup. `GET /healthz` returns 200 when the database is reachable and 503 otherwise.

Run a single instance. The rate limiter and the write-key cache live in process memory, so several instances would each allow the full rate limit and could take up to 30 seconds to notice a rotated key. Both sit behind small interfaces (`RateLimiter`, `WriteKeyCache`) if that ever needs to change.

A daily job inside the process creates the next month's event partition and drops partitions older than `RETENTION_MONTHS`.

## Layout

```
src/
  index.ts          startup: config, migrations, maintenance job, server
  app.ts            route mounting and shared dependencies
  auth/             OIDC client, sessions, tokens, the viewer middleware
  roles.ts          user / admin / superadmin
  projects.ts       projects and the one visibility rule (resolveProject)
  ingest/           rate limiter, country, user-agent and referrer derivation
  reports.ts        every report, as SQL over raw events
  export.ts         streamed CSV
  routes/           ingest, auth, dashboard pages, reports and export, MCP
  views/            server-rendered pages (Hono JSX)
tracker/t.js        the snippet; `npm run build:tracker` regenerates t.min.js
migrations/         numbered SQL files applied in order
```
