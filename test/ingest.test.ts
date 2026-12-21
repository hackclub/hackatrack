import { describe, expect, it } from "vitest";
import {
  countryFromTimezone,
  pageInfo,
  parseUserAgent,
  placeFromRecord,
  referrerHost,
} from "../src/ingest/derive.ts";
import { MemoryRateLimiter } from "../src/ingest/ratelimit.ts";
import {
  ENGAGEMENT_LAG_SECONDS,
  MAX_BODY_BYTES,
  MAX_ENGAGED_SECONDS,
} from "../src/routes/ingest.ts";
import { BERLIN, createProjectVia, makeApp, signIn, testConfig, useDb } from "./helpers.ts";

const sql = useDb();

const CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

async function setup(overrides: Parameters<typeof makeApp>[1] = {}) {
  const ctx = makeApp(sql, overrides);
  const owner = await signIn(ctx.app, ctx.oidc, { sub: "owner" });
  const projectId = await createProjectVia(owner, "site");
  const key = (await sql`select write_key from projects`)[0]!.write_key as string;

  const send = (
    event: Record<string, unknown>,
    opts: { ip?: string; headers?: Record<string, string>; raw?: string } = {},
  ) =>
    ctx.app.request(
      "/ingest",
      {
        method: "POST",
        headers: { "content-type": "text/plain", ...opts.headers },
        body: opts.raw ?? JSON.stringify({ key, type: "pageview", visitor: "v1", ...event }),
      },
      { incoming: { socket: { remoteAddress: opts.ip ?? "192.0.2.1" } } },
    );
  const events = () => sql`select * from events order by ts`;
  return { ...ctx, owner, projectId, key, send, events };
}

describe("ingestion endpoint", () => {
  it("accepts a valid page visit, which then appears in the project's reports", async () => {
    const t = await setup();
    const res = await t.send({ url: "https://example.com/pricing?x=1" });
    expect(res.status).toBe(202);
    const [e] = await t.events();
    expect(e).toMatchObject({
      project_id: t.projectId,
      type: "pageview",
      path: "/pricing",
      visitor_id: "v1",
    });
    const dashboard = await (await t.owner.get(`/projects/${t.projectId}`)).text();
    expect(dashboard).toContain("/pricing");
  });

  it("rejects an unknown write key and stores nothing", async () => {
    const t = await setup();
    expect((await t.send({ key: "pk_nope" })).status).toBe(401);
    expect(await t.events()).toHaveLength(0);
  });

  it("rejects malformed events and stores nothing", async () => {
    const t = await setup();
    expect((await t.send({}, { raw: "not json" })).status).toBe(400);
    expect((await t.send({ type: "click" })).status).toBe(400);
    expect((await t.send({ visitor: "" })).status).toBe(400);
    expect((await t.send({ visitor: "has spaces" })).status).toBe(400);
    expect((await t.send({ type: "custom" })).status).toBe(400); // custom needs a name
    expect(await t.events()).toHaveLength(0);
  });

  it("rejects an oversized event", async () => {
    const t = await setup();
    const res = await t.send({ props: { blob: "x".repeat(MAX_BODY_BYTES) } });
    expect(res.status).toBe(413);
    expect(await t.events()).toHaveLength(0);
  });

  it("is callable from any origin without a preflight-requiring header", async () => {
    const t = await setup();
    const res = await t.send({}, { headers: { origin: "https://example.com" } });
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const preflight = await t.app.request("/ingest", { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
  });

  it("stores a custom event with its name and properties", async () => {
    const t = await setup();
    await t.send({ type: "custom", name: "signup", props: { plan: "free", seats: 3 } });
    const [e] = await t.events();
    expect(e).toMatchObject({ type: "custom", name: "signup", props: { plan: "free", seats: 3 } });
  });

  it("accepts a native client that supplies its own visitor ID and path", async () => {
    const t = await setup();
    const res = await t.send(
      { visitor: "9b2e7c1a-4d3f-4e8a-9c1b-2f6d7e8a9b0c", path: "/home", utm_source: "newsletter" },
      { headers: { "user-agent": "okhttp/4.12.0" } },
    );
    expect(res.status).toBe(202);
    const [e] = await t.events();
    expect(e).toMatchObject({
      visitor_id: "9b2e7c1a-4d3f-4e8a-9c1b-2f6d7e8a9b0c",
      path: "/home",
      utm_source: "newsletter",
    });
  });
});

describe("derived location and device", () => {
  it("stores the country from the IP, and neither the IP nor the user-agent", async () => {
    const t = await setup();
    await t.send(
      { timezone: "Europe/Madrid" },
      { ip: "203.0.113.7", headers: { "user-agent": CHROME_MAC } },
    );
    const [e] = await t.events();
    expect(e).toMatchObject({ country: "DE", device: "Desktop", browser: "Chrome", os: "macOS" });
    const stored = JSON.stringify(e);
    expect(stored).not.toContain("203.0.113.7");
    expect(stored).not.toContain("AppleWebKit");
    const columns = (
      await sql`select column_name from information_schema.columns where table_name = 'events'`
    ).map((r) => r.column_name);
    expect(columns.some((c) => /ip|agent|address/.test(c))).toBe(false);
  });

  it("falls back to the timezone when the IP does not resolve", async () => {
    const t = await setup();
    await t.send({ timezone: "Europe/Madrid" }, { ip: "192.0.2.50" });
    // A timezone names a country at most: region and city stay unknown.
    expect((await t.events())[0]).toMatchObject({ country: "ES", region: null, city_id: null });
  });

  it("stores the region and city an IP resolves to, with their names kept once", async () => {
    const t = await setup();
    await t.send({}, { ip: "203.0.113.20" });
    await t.send({ visitor: "v2" }, { ip: "203.0.113.20" });
    const events = await t.events();
    expect(events).toHaveLength(2);
    for (const e of events) {
      expect(e).toMatchObject({ country: "DE", region: "DE-BE", city_id: BERLIN.id });
    }
    expect(await sql`select * from cities`).toEqual([
      { id: BERLIN.id, name: "Berlin", country: "DE", region: "DE-BE", lat: 52.52, lon: 13.4 },
    ]);
    expect(await sql`select * from regions`).toEqual([{ code: "DE-BE", name: "Berlin" }]);
    // Nothing finer than the city is kept: no address and no coordinates on the event.
    const stored = JSON.stringify(events);
    expect(stored).not.toContain("203.0.113.20");
    expect(stored).not.toContain("52.52");
    const columns = (
      await sql`select column_name from information_schema.columns where table_name = 'events'`
    ).map((r) => r.column_name);
    expect(columns.some((c) => /lat|lon|coord/.test(c))).toBe(false);
  });

  it("stores a country alone when the IP resolves no further", async () => {
    const t = await setup();
    await t.send({}, { ip: "203.0.113.7" });
    expect((await t.events())[0]).toMatchObject({ country: "DE", region: null, city_id: null });
    expect(await sql`select * from cities`).toHaveLength(0);
  });

  it("reduces a database record to country, region and a rounded city position", () => {
    const record = {
      country: { iso_code: "US" },
      subdivisions: [{ iso_code: "CA", names: { en: "California" } }],
      city: { geoname_id: 5391959, names: { en: "San Francisco" } },
      location: { latitude: 37.774929, longitude: -122.419416 },
      postal: { code: "94103" },
    } as unknown as Parameters<typeof placeFromRecord>[0];
    expect(placeFromRecord(record)).toEqual({
      country: "US",
      region: { code: "US-CA", name: "California" },
      city: { id: 5391959, name: "San Francisco", lat: 37.8, lon: -122.4 },
    });
    // What a Country database returns.
    const countryOnly = { country: { iso_code: "FR" } } as Parameters<typeof placeFromRecord>[0];
    expect(placeFromRecord(countryOnly)).toEqual({ country: "FR", region: null, city: null });
    expect(placeFromRecord(null)).toBeNull();
  });

  it("stores an unknown country when neither resolves", async () => {
    const t = await setup();
    await t.send({ timezone: "Mars/Olympus" }, { ip: "192.0.2.50" });
    await t.send({ visitor: "v2" }, { ip: "not-an-ip" });
    expect((await t.events()).map((e) => e.country)).toEqual([null, null]);
    expect(countryFromTimezone("America/New_York")).toBe("US");
  });

  it("classifies user-agents coarsely", () => {
    expect(parseUserAgent(CHROME_MAC)).toEqual({
      device: "Desktop",
      browser: "Chrome",
      os: "macOS",
    });
    expect(parseUserAgent(SAFARI_IPHONE)).toEqual({
      device: "Mobile",
      browser: "Safari",
      os: "iOS",
    });
    expect(
      parseUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
      ),
    ).toEqual({ device: "Desktop", browser: "Firefox", os: "Windows" });
    expect(
      parseUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      ).browser,
    ).toBe("Edge");
    expect(
      parseUserAgent(
        "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      ),
    ).toMatchObject({ device: "Tablet", os: "Android" });
    expect(parseUserAgent(undefined)).toEqual({ device: null, browser: null, os: null });
    expect(parseUserAgent("curl/8.7.1")).toEqual({ device: null, browser: null, os: null });
  });
});

describe("engagement time events", () => {
  it("records the visible seconds without adding a page visit or custom event", async () => {
    const t = await setup();
    const res = await t.send({ type: "engagement", seconds: 45 });
    expect(res.status).toBe(202);
    expect(await t.events()).toMatchObject([
      { type: "engagement", engaged_seconds: 45, name: null, visitor_id: "v1" },
    ]);
  });

  it("counts at most 30 minutes from one event", async () => {
    const t = await setup();
    expect((await t.send({ type: "engagement", seconds: 3 * 3600 })).status).toBe(202);
    expect((await t.events())[0]!.engaged_seconds).toBe(MAX_ENGAGED_SECONDS);
    expect(MAX_ENGAGED_SECONDS).toBe(1800);
  });

  it("rejects zero, negative or missing seconds and stores nothing", async () => {
    const t = await setup();
    expect((await t.send({ type: "engagement", seconds: 0 })).status).toBe(400);
    expect((await t.send({ type: "engagement", seconds: -5 })).status).toBe(400);
    expect((await t.send({ type: "engagement" })).status).toBe(400);
    expect(await t.events()).toHaveLength(0);
  });

  it("dates the event back to its page visit, by a day at most", async () => {
    const t = await setup();
    const before = Date.now();
    await t.send({ type: "engagement", seconds: 20, elapsed: 3 * 3600 });
    await t.send({ type: "engagement", seconds: 20, elapsed: 30 * 24 * 3600, visitor: "v2" });
    const after = Date.now();
    const [capped, threeHours] = (await t.events()).map((e) => (e.ts as Date).getTime());
    // Two seconds after the page visit it belongs to, never before it.
    const lag = ENGAGEMENT_LAG_SECONDS * 1000;
    expect(threeHours).toBeGreaterThanOrEqual(before - 3 * 3600_000 + lag - 5);
    expect(threeHours).toBeLessThanOrEqual(after - 3 * 3600_000 + lag);
    expect(capped).toBeGreaterThanOrEqual(before - 24 * 3600_000 + lag - 5);
    expect(capped).toBeLessThanOrEqual(after - 24 * 3600_000 + lag);
  });

  it("leaves other event types on the current time and without engaged seconds", async () => {
    const t = await setup();
    const before = Date.now();
    await t.send({ elapsed: 3600, seconds: 30 });
    const [e] = await t.events();
    expect(e!.engaged_seconds).toBeNull();
    expect((e!.ts as Date).getTime()).toBeGreaterThanOrEqual(before - 5);
  });
});

describe("traffic source", () => {
  it("stores only the referring hostname", async () => {
    const t = await setup();
    await t.send({
      url: "https://example.com/",
      referrer: "https://news.example.org/item?id=42",
    });
    const [e] = await t.events();
    expect(e!.referrer_host).toBe("news.example.org");
    expect(JSON.stringify(e)).not.toContain("id=42");
  });

  it("marks a visit with no referrer, or one from the same site, as direct", async () => {
    const t = await setup();
    await t.send({ url: "https://example.com/a" });
    await t.send({ url: "https://example.com/b", referrer: "https://example.com/a" });
    expect((await t.events()).map((e) => e.referrer_host)).toEqual([null, null]);
  });

  it("captures UTM tags and drops the rest of the query string", async () => {
    const t = await setup();
    await t.send({
      url: "https://example.com/p?utm_source=hn&utm_medium=social&utm_campaign=launch&email=a@b.c",
    });
    const [e] = await t.events();
    expect(e).toMatchObject({
      path: "/p",
      utm_source: "hn",
      utm_medium: "social",
      utm_campaign: "launch",
    });
    expect(JSON.stringify(e)).not.toContain("a@b.c");
    expect(referrerHost("https://www.google.com/search?q=x", "https://example.com/")).toBe(
      "google.com",
    );
    expect(referrerHost("android-app://com.example", "https://example.com/")).toBeNull();
    expect(pageInfo("nonsense").path).toBeNull();
  });
});

describe("automated traffic", () => {
  it("discards events from a known crawler running the snippet", async () => {
    const t = await setup();
    const res = await t.send(
      {},
      { headers: { "user-agent": GOOGLEBOT, origin: "https://example.com" } },
    );
    expect(res.status).toBe(202);
    expect(await t.events()).toHaveLength(0);
  });
});

describe("per-IP rate limiting", () => {
  it("rejects events over the limit without storing them, and leaves other IPs alone", async () => {
    const t = await setup({ rateLimiter: new MemoryRateLimiter(3) });
    for (let i = 0; i < 3; i++) expect((await t.send({}, { ip: "198.51.100.1" })).status).toBe(202);
    const limited = await t.send({}, { ip: "198.51.100.1" });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await t.send({}, { ip: "198.51.100.2" })).status).toBe(202);
    expect(await t.events()).toHaveLength(4);
  });

  it("accepts events again after the window passes", () => {
    const limiter = new MemoryRateLimiter(2, 60_000);
    const t0 = 1_000_000 * 60_000;
    expect(limiter.hit("a", t0).allowed).toBe(true);
    expect(limiter.hit("a", t0 + 1).allowed).toBe(true);
    expect(limiter.hit("a", t0 + 2)).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect(limiter.hit("b", t0 + 2).allowed).toBe(true);
    expect(limiter.hit("a", t0 + 60_000).allowed).toBe(true);
  });

  it("defaults to a limit generous enough for a shared network", () => {
    expect(testConfig.rateLimitPerMinute).toBeGreaterThanOrEqual(600);
  });

  it("ignores X-Forwarded-For unless a trusted proxy is configured", async () => {
    const spoof = (n: number) => ({
      headers: { "x-forwarded-for": `10.0.0.${n}` },
      ip: "198.51.100.1",
    });
    const untrusted = await setup({ rateLimiter: new MemoryRateLimiter(2) });
    await untrusted.send({}, spoof(1));
    await untrusted.send({}, spoof(2));
    // Changing the header does not buy a fresh allowance: the socket address is what counts.
    expect((await untrusted.send({}, spoof(3))).status).toBe(429);
  });

  it("uses the proxy-appended address when a trusted proxy is configured", async () => {
    const trusted = await setup({
      rateLimiter: new MemoryRateLimiter(1),
      config: { ...testConfig, trustedProxy: true },
    });
    const via = (xff: string) => trusted.send({}, { headers: { "x-forwarded-for": xff } });
    expect((await via("1.1.1.1, 203.0.113.7")).status).toBe(202);
    // Same real client, different forged first entry: still limited.
    expect((await via("9.9.9.9, 203.0.113.7")).status).toBe(429);
    expect((await via("1.1.1.1, 198.51.100.9")).status).toBe(202);
    expect((await trusted.events()).map((e) => e.country)).toEqual(["DE", "US"]);
  });
});
