import { afterAll, beforeEach } from "vitest";
import { createApp, type Deps } from "../src/app.ts";
import type { Claims, OidcClient } from "../src/auth/oidc.ts";
import type { Config } from "../src/config.ts";
import { connect, ensureEventPartition, type Sql } from "../src/db.ts";
import { createGeo, type Place } from "../src/ingest/derive.ts";
import { PlaceRegistry } from "../src/ingest/places.ts";
import { MemoryRateLimiter } from "../src/ingest/ratelimit.ts";
import { LeaderboardCache } from "../src/leaderboard.ts";
import { WriteKeyCache } from "../src/routes/ingest.ts";
import { testDatabaseUrl } from "./global-setup.ts";

export const ORIGIN = "http://localhost:3000";

export const testConfig: Config = {
  databaseUrl: testDatabaseUrl(),
  baseUrl: ORIGIN,
  port: 3000,
  hcaClientId: "client-id",
  hcaClientSecret: "client-secret",
  hcaIssuer: "https://auth.test",
  superadminSlackId: "USUPER01",
  trustedProxy: false,
  rateLimitPerMinute: 600,
  apiRateLimitPerMinute: 120,
  retentionMonths: 13,
  geoMinVisitors: 5,
  stripeAllowTestKeys: false,
};

/** A connection to the test database that is emptied before every test in the file. */
export function useDb(): Sql {
  const sql = connect(testDatabaseUrl(), 4);
  beforeEach(async () => {
    const parts = await sql<{ name: string }[]>`
      select c.relname as name from pg_inherits i
      join pg_class c on c.oid = i.inhrelid
      join pg_class p on p.oid = i.inhparent where p.relname = 'events'`;
    for (const { name } of parts) await sql.unsafe(`drop table ${name}`);
    await sql`truncate users, sessions, access_tokens, admins, admin_changes, projects, events,
                      reported_sales, stripe_connections, stripe_payments, fx_rates,
                       regions, cities
              restart identity cascade`;
    await ensureEventPartition(sql, new Date());
  });
  afterAll(async () => {
    await sql.end();
  });
  return sql;
}

/** Stands in for Hack Club Auth: the next sign-in yields whatever `claims` is set to. */
export class StubOidc implements OidcClient {
  claims: Claims | Error = { sub: "ident!a", email: "a@x.test", name: "Ada", slackId: null };
  async authUrl(state: string) {
    return `https://auth.test/oauth/authorize?state=${state}`;
  }
  async exchange() {
    if (this.claims instanceof Error) throw this.claims;
    return this.claims;
  }
}

export const BERLIN = { id: 2950159, name: "Berlin", lat: 52.52, lon: 13.4 };
export const SAN_FRANCISCO = { id: 5391959, name: "San Francisco", lat: 37.77, lon: -122.42 };

const KNOWN_ADDRESSES: Record<string, Partial<Place>> = {
  // A country and nothing finer, as a Country database or a sparse record gives.
  "203.0.113.7": { country: "DE" },
  "198.51.100.9": { country: "US" },
  "203.0.113.20": { country: "DE", region: { code: "DE-BE", name: "Berlin" }, city: BERLIN },
  "198.51.100.20": {
    country: "US",
    region: { code: "US-CA", name: "California" },
    city: SAN_FRANCISCO,
  },
};

/** Known addresses resolve to a place; everything else falls back to the timezone. */
export const testGeo = createGeo((ip) => KNOWN_ADDRESSES[ip] ?? null);

export function makeApp(sql: Sql, overrides: Partial<Deps> = {}) {
  const oidc = new StubOidc();
  const deps: Deps = {
    sql,
    config: testConfig,
    oidc,
    rateLimiter: new MemoryRateLimiter(testConfig.rateLimitPerMinute),
    apiLimiter: new MemoryRateLimiter(testConfig.apiRateLimitPerMinute),
    geo: testGeo,
    places: new PlaceRegistry(sql),
    writeKeys: new WriteKeyCache(sql),
    // No caching in tests: every request recomputes the totals.
    leaderboard: new LeaderboardCache(sql, 0),
    stripe: null,
    ...overrides,
  };
  const app = createApp(deps);
  return { app, deps, oidc };
}

type App = ReturnType<typeof createApp>;

const cookieFrom = (res: Response, name: string) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .find((c) => c.startsWith(`${name}=`));

/** Runs the whole sign-in flow and returns a browser-like client holding the session. */
export async function signIn(app: App, oidc: StubOidc, claims: Partial<Claims> & { sub: string }) {
  oidc.claims = {
    email: `${claims.sub}@x.test`,
    name: claims.sub,
    slackId: null,
    ...claims,
  };
  const start = await app.request("/auth/login");
  const state = new URL(start.headers.get("location")!).searchParams.get("state");
  const done = await app.request(`/auth/callback?code=c&state=${state}`, {
    headers: { cookie: cookieFrom(start, "oauth_state")! },
  });
  const cookie = cookieFrom(done, "sid");
  if (!cookie) throw new Error(`sign-in failed with status ${done.status}`);
  return client(app, cookie);
}

export function client(app: App, cookie: string) {
  return {
    cookie,
    get: async (path: string) => app.request(path, { headers: { cookie } }),
    post: async (path: string, form: Record<string, string> = {}, origin = ORIGIN) =>
      app.request(path, {
        method: "POST",
        headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form),
      }),
  };
}

export type Client = ReturnType<typeof client>;

/** Creates a project through the UI route and returns its id. */
export async function createProjectVia(c: Client, name: string, shared = true): Promise<string> {
  const res = await c.post("/projects", shared ? { name, shared: "on" } : { name });
  const match = /\/projects\/([0-9a-f-]{36})\/setup/.exec(res.headers.get("location") ?? "");
  if (!match) throw new Error(`project creation failed with status ${res.status}`);
  return match[1]!;
}

export type SeedEvent = {
  ts: string | Date;
  visitor: string;
  type?: "pageview" | "custom" | "engagement";
  /** Visible seconds; only meaningful on engagement events. */
  seconds?: number;
  region?: string | null;
  cityId?: number | null;
  name?: string;
  path?: string;
  referrer?: string | null;
  utmSource?: string | null;
  country?: string | null;
  device?: string | null;
  browser?: string | null;
  os?: string | null;
  props?: Record<string, unknown>;
};

/** Inserts events directly, creating whichever monthly partitions they need. */
export async function seedEvents(sql: Sql, projectId: string, events: SeedEvent[]) {
  const months = new Set<string>();
  for (const e of events) {
    const ts = new Date(e.ts);
    const month = ts.toISOString().slice(0, 7);
    if (!months.has(month)) {
      months.add(month);
      await ensureEventPartition(sql, ts);
    }
  }
  const rows = events.map((e) => ({
    project_id: projectId,
    ts: new Date(e.ts),
    type: e.type ?? "pageview",
    name: e.name ?? null,
    path: e.path ?? (e.type === "custom" ? null : "/"),
    region: e.region ?? null,
    city_id: e.cityId ?? null,
    engaged_seconds: e.type === "engagement" ? (e.seconds ?? 1) : null,
    referrer_host: e.referrer ?? null,
    utm_source: e.utmSource ?? null,
    country: e.country ?? null,
    device: e.device ?? null,
    browser: e.browser ?? null,
    os: e.os ?? null,
    visitor_id: e.visitor,
    props: e.props ? sql.json(e.props as never) : null,
  }));
  for (let i = 0; i < rows.length; i += 2000) {
    await sql`insert into events ${sql(rows.slice(i, i + 2000))}`;
  }
}
