import { describe, expect, it } from "vitest";
import type { Viewer } from "../src/auth/viewer.ts";
import { computeTotals } from "../src/leaderboard.ts";
import { resolveProject, type VisibleProject } from "../src/projects.ts";
import {
  DIMENSIONS,
  getBreakdown,
  getCustomEvents,
  getEngagement,
  getGeography,
  getLifespan,
  getOverview,
  getRetention,
  getTimeseries,
  hasAnyEvents,
  OTHER,
  type Range,
  resolvePlace,
  UNKNOWN,
  type VisiblePlace,
} from "../src/reports.ts";
import {
  BERLIN,
  createProjectVia,
  makeApp,
  SAN_FRANCISCO,
  type SeedEvent,
  seedEvents,
  signIn,
  useDb,
} from "./helpers.ts";

const sql = useDb();
const DEC: Range = { from: new Date("2026-12-01T00:00:00Z"), to: new Date("2026-12-11T00:00:00Z") };
const NOW = new Date("2026-12-11T00:00:00Z");
const MIN = 5;
const LOS_ANGELES = { id: 5368361, name: "Los Angeles", lat: 34.05, lon: -118.24 };
const POTSDAM = { id: 2852458, name: "Potsdam", lat: 52.4, lon: 13.07 };

async function project(events: SeedEvent[] = [], name = "site") {
  const ctx = makeApp(sql);
  const owner = await signIn(ctx.app, ctx.oidc, { sub: "owner", slackId: "U0OWNER01" });
  const id = await createProjectVia(owner, name);
  const [u] = await sql`select id from users where oauth_sub = 'owner'`;
  const viewer: Viewer = {
    id: u!.id,
    sub: "owner",
    email: "",
    name: "",
    slackId: null,
    role: "user",
    isAdmin: false,
    via: "session",
  };
  const p = (await resolveProject(sql, viewer, id)) as VisibleProject;
  await seedEvents(sql, id, events);
  return { ...ctx, owner, id, p, viewer };
}

/** The lookup rows ingestion would have written for the places the tests use. */
async function seedPlaces() {
  await sql`insert into regions (code, name) values
    ('US-CA', 'California'), ('DE-BE', 'Berlin'), ('DE-BB', 'Brandenburg')`;
  const rows = [
    { ...SAN_FRANCISCO, country: "US", region: "US-CA" },
    { ...LOS_ANGELES, country: "US", region: "US-CA" },
    { ...BERLIN, country: "DE", region: "DE-BE" },
    { ...POTSDAM, country: "DE", region: "DE-BB" },
  ];
  await sql`insert into cities ${sql(rows)}`;
}

/** `n` visitors with one page visit each, from one place. */
const visitors = (
  n: number,
  prefix: string,
  place: Pick<SeedEvent, "country" | "region" | "cityId">,
  day = "2026-12-02",
): SeedEvent[] =>
  Array.from({ length: n }, (_, i) => ({
    ts: `${day}T10:${String(i % 60).padStart(2, "0")}:00Z`,
    visitor: `${prefix}${i}`,
    ...place,
  }));

const SF = { country: "US", region: "US-CA", cityId: SAN_FRANCISCO.id };
const LA = { country: "US", region: "US-CA", cityId: LOS_ANGELES.id };
const BER = { country: "DE", region: "DE-BE", cityId: BERLIN.id };
const POT = { country: "DE", region: "DE-BB", cityId: POTSDAM.id };

describe("engagement events do not change other reports", () => {
  it("leaves every existing figure untouched, on the dashboard reports and the leaderboard", async () => {
    await seedPlaces();
    const { p, id } = await project([
      { ts: "2026-11-25T09:00:00Z", visitor: "a", ...BER },
      { ts: "2026-12-02T10:00:00Z", visitor: "a", path: "/", referrer: "news.test", ...BER },
      { ts: "2026-12-02T10:05:00Z", visitor: "a", path: "/pricing", ...BER },
      { ts: "2026-12-02T10:06:00Z", visitor: "a", type: "custom", name: "signup", ...BER },
      { ts: "2026-12-03T15:00:00Z", visitor: "b", path: "/", utmSource: "hn", ...SF },
      { ts: "2026-12-09T15:00:00Z", visitor: "b", path: "/", ...SF },
      ...visitors(6, "s", SF, "2026-12-04"),
    ]);

    const snapshot = async () => ({
      overview: await getOverview(sql, p, DEC),
      timeseries: await getTimeseries(sql, p, DEC),
      breakdowns: await Promise.all(DIMENSIONS.map((d) => getBreakdown(sql, p, DEC, d))),
      customEvents: await getCustomEvents(sql, p, DEC),
      retention: await getRetention(sql, p, DEC, NOW),
      geography: await getGeography(sql, p, DEC, MIN),
      lifespan: await getLifespan(sql, p, DEC),
      leaderboard: await computeTotals(sql, NOW),
      engagement: (({ sessions, pagesPerSession, avgSessionSeconds, singlePageRate }) => ({
        sessions,
        pagesPerSession,
        avgSessionSeconds,
        singlePageRate,
      }))(await getEngagement(sql, p, DEC)),
    });
    const before = await snapshot();
    expect(before.overview).toEqual({ visitors: 8, pageviews: 10, sessions: 9 });

    await seedEvents(sql, id, [
      // Beside its page visit, where the snippet's events land.
      { ts: "2026-12-02T10:00:02Z", visitor: "a", type: "engagement", seconds: 200, ...BER },
      // Three hours after the visitor's last page visit, as a client that does not date it back sends it.
      { ts: "2026-12-02T13:05:00Z", visitor: "a", type: "engagement", seconds: 90, ...BER },
      // On a day and in a country where this visitor has no other event.
      { ts: "2026-12-06T08:00:00Z", visitor: "b", type: "engagement", seconds: 30, ...POT },
      // Long after everything else, which must not stretch anyone's lifespan.
      { ts: "2026-12-10T23:00:00Z", visitor: "s0", type: "engagement", seconds: 30, ...SF },
      // From a visitor with no page visit at all.
      { ts: "2026-12-05T08:00:00Z", visitor: "ghost", type: "engagement", seconds: 30, ...BER },
    ]);

    expect(await snapshot()).toEqual(before);
  });

  it("does not let engagement events alone make a project look like it has data", async () => {
    const { p } = await project([
      { ts: "2026-12-05T08:00:00Z", visitor: "ghost", type: "engagement", seconds: 30 },
    ]);
    expect(await hasAnyEvents(sql, p)).toBe(false);
  });

  it("keeps one session when a tab is closed hours after the page was loaded", async () => {
    const { p } = await project([
      { ts: "2026-12-02T10:00:00Z", visitor: "a" },
      { ts: "2026-12-02T13:00:00Z", visitor: "a", type: "engagement", seconds: 600 },
    ]);
    expect(await getOverview(sql, p, DEC)).toEqual({ visitors: 1, pageviews: 1, sessions: 1 });
    expect(await getEngagement(sql, p, DEC)).toMatchObject({
      sessions: 1,
      singlePageRate: 1,
      avgTimeOnSiteSeconds: 600,
    });
  });
});

describe("time on site", () => {
  it("averages the visible time of measured sessions", async () => {
    const { p } = await project([
      { ts: "2026-12-02T10:00:00Z", visitor: "a" },
      { ts: "2026-12-02T10:00:02Z", visitor: "a", type: "engagement", seconds: 60 },
      { ts: "2026-12-02T11:00:00Z", visitor: "b" },
      { ts: "2026-12-02T11:00:02Z", visitor: "b", type: "engagement", seconds: 120 },
    ]);
    expect(await getEngagement(sql, p, DEC)).toMatchObject({
      sessions: 2,
      avgTimeOnSiteSeconds: 90,
      medianTimeOnSiteSeconds: 90,
      measuredShare: 1,
      estimated: false,
      // The old figure is still returned, and is zero for these one-page sessions.
      avgSessionSeconds: 0,
    });
  });

  it("adds up several engagement events within one session, and keeps sessions apart", async () => {
    const { p } = await project([
      { ts: "2026-12-02T10:00:00Z", visitor: "a", path: "/" },
      { ts: "2026-12-02T10:00:02Z", visitor: "a", type: "engagement", seconds: 10 },
      { ts: "2026-12-02T10:00:03Z", visitor: "a", type: "engagement", seconds: 20 },
      { ts: "2026-12-02T10:05:00Z", visitor: "a", path: "/b" },
      { ts: "2026-12-02T10:05:02Z", visitor: "a", type: "engagement", seconds: 30 },
      // A second session for the same visitor, two hours later.
      { ts: "2026-12-02T12:05:00Z", visitor: "a", path: "/" },
      { ts: "2026-12-02T12:05:02Z", visitor: "a", type: "engagement", seconds: 100 },
    ]);
    expect(await getEngagement(sql, p, DEC)).toMatchObject({
      sessions: 2,
      avgTimeOnSiteSeconds: 80, // 60 and 100
      medianTimeOnSiteSeconds: 80,
    });
  });

  it("uses only measured sessions and reports how many were measured", async () => {
    const events: SeedEvent[] = [];
    for (let i = 0; i < 100; i++) {
      events.push({ ts: "2026-12-02T10:00:00Z", visitor: `v${i}` });
      if (i < 80) {
        events.push({
          ts: "2026-12-02T10:00:02Z",
          visitor: `v${i}`,
          type: "engagement",
          seconds: i < 40 ? 20 : 40,
        });
      }
    }
    const { p } = await project(events);
    const e = await getEngagement(sql, p, DEC);
    expect(e).toMatchObject({ sessions: 100, estimated: false, avgTimeOnSiteSeconds: 30 });
    expect(e.measuredShare).toBeCloseTo(0.8);
    expect(e.medianTimeOnSiteSeconds).toBe(30);
  });

  it("falls back to first-to-last-event time, marked as an estimate, when nothing was measured", async () => {
    const { p } = await project([
      { ts: "2026-12-02T10:00:00Z", visitor: "a" },
      { ts: "2026-12-02T10:05:00Z", visitor: "a", path: "/b" },
      { ts: "2026-12-02T10:00:00Z", visitor: "b" },
    ]);
    expect(await getEngagement(sql, p, DEC)).toMatchObject({
      sessions: 2,
      avgTimeOnSiteSeconds: 150, // 300 and 0
      medianTimeOnSiteSeconds: 150,
      measuredShare: 0,
      estimated: true,
    });
  });
});

describe("visitor lifespan", () => {
  it("measures the days between a visitor's first and last visit", async () => {
    const { p } = await project([
      { ts: "2026-03-01T12:00:00Z", visitor: "a" },
      { ts: "2026-03-05T12:00:00Z", visitor: "a" },
      { ts: "2026-03-11T12:00:00Z", visitor: "a" },
    ]);
    const march: Range = {
      from: new Date("2026-03-01T00:00:00Z"),
      to: new Date("2026-03-12T00:00:00Z"),
    };
    expect(await getLifespan(sql, p, march)).toEqual({
      visitors: 1,
      returning: 1,
      returningShare: 1,
      avgLifespanDays: 10,
      medianLifespanDays: 10,
    });
  });

  it("reports the share who returned and averages over those visitors only", async () => {
    const events: SeedEvent[] = [];
    for (let i = 0; i < 100; i++) {
      events.push({ ts: "2026-12-02T10:00:00Z", visitor: `v${i}` });
      // 30 come back: 10 after two days, 20 after six.
      if (i < 10) events.push({ ts: "2026-12-04T10:00:00Z", visitor: `v${i}` });
      else if (i < 30) events.push({ ts: "2026-12-08T10:00:00Z", visitor: `v${i}` });
      // A second visit on the same day is not coming back.
      else if (i < 40) events.push({ ts: "2026-12-02T20:00:00Z", visitor: `v${i}` });
    }
    const { p } = await project(events);
    const l = await getLifespan(sql, p, DEC);
    expect(l).toMatchObject({ visitors: 100, returning: 30, medianLifespanDays: 6 });
    expect(l.returningShare).toBeCloseTo(0.3);
    expect(l.avgLifespanDays).toBe(4.7); // (10 * 2 + 20 * 6) / 30
  });

  it("looks beyond the range for the first and last visit", async () => {
    const { p } = await project([
      { ts: "2026-11-20T10:00:00Z", visitor: "a" }, // before the range
      { ts: "2026-12-05T10:00:00Z", visitor: "a" },
      { ts: "2026-12-15T10:00:00Z", visitor: "a" }, // after the range
      { ts: "2026-11-20T10:00:00Z", visitor: "gone" }, // never in the range: not counted
      { ts: "2026-11-25T10:00:00Z", visitor: "gone" },
    ]);
    expect(await getLifespan(sql, p, DEC)).toMatchObject({
      visitors: 1,
      returning: 1,
      avgLifespanDays: 25,
    });
  });

  it("returns nulls, not zeros, when nobody has returned", async () => {
    const { p } = await project([{ ts: "2026-12-02T10:00:00Z", visitor: "a" }]);
    expect(await getLifespan(sql, p, DEC)).toEqual({
      visitors: 1,
      returning: 0,
      returningShare: 0,
      avgLifespanDays: null,
      medianLifespanDays: null,
    });
    const empty = await project([], "empty");
    expect((await getLifespan(sql, empty.p, DEC)).returningShare).toBeNull();
  });
});

describe("geography report", () => {
  it("nests regions under countries and cities under regions, most visitors first", async () => {
    await seedPlaces();
    const { p } = await project([
      ...visitors(7, "sf", SF),
      ...visitors(5, "la", LA),
      ...visitors(6, "be", BER),
      { ts: "2026-12-03T10:00:00Z", visitor: "sf0", ...SF }, // a second page visit
    ]);
    const geo = await getGeography(sql, p, DEC, MIN);
    expect(geo).toMatchObject([
      {
        code: "US",
        name: "United States",
        visitors: 12,
        pageviews: 13,
        regions: [
          {
            kind: "named",
            code: "US-CA",
            name: "California",
            visitors: 12,
            cities: [
              { kind: "named", id: SAN_FRANCISCO.id, name: "San Francisco", visitors: 7 },
              { kind: "named", id: LOS_ANGELES.id, name: "Los Angeles", visitors: 5 },
            ],
          },
        ],
      },
      {
        code: "DE",
        name: "Germany",
        visitors: 6,
        regions: [{ code: "DE-BE", cities: [{ name: "Berlin", visitors: 6, lat: 52.52 }] }],
      },
    ]);
    expect(geo[0]!.regions[0]!.cities[0]).toMatchObject({ pageviews: 8, lon: -122.42 });
  });

  it("never names a city below the minimum, and names one that reaches it", async () => {
    await seedPlaces();
    const { p } = await project([...visitors(5, "sf", SF), ...visitors(3, "la", LA)]);
    const geo = await getGeography(sql, p, DEC, MIN);
    expect(geo[0]!.regions[0]!.cities).toMatchObject([
      { kind: "named", name: "San Francisco", visitors: 5 },
      { kind: "other", id: null, name: OTHER, visitors: 3, lat: null, lon: null },
    ]);
    expect(JSON.stringify(geo)).not.toContain("Los Angeles");
    expect(JSON.stringify(geo)).not.toContain(String(LOS_ANGELES.id));
  });

  it("groups a whole region that is below the minimum, along with its cities", async () => {
    await seedPlaces();
    const { p } = await project([...visitors(6, "be", BER), ...visitors(2, "po", POT)]);
    const [germany] = await getGeography(sql, p, DEC, MIN);
    expect(germany).toMatchObject({
      visitors: 8,
      regions: [
        { kind: "named", code: "DE-BE", visitors: 6 },
        { kind: "other", code: null, name: OTHER, visitors: 2 },
      ],
    });
    expect(JSON.stringify(germany)).not.toMatch(/Potsdam|Brandenburg|DE-BB/);
  });

  it("counts events without a region or city in the country and lists them as unknown", async () => {
    await seedPlaces();
    const { p } = await project([
      ...visitors(6, "be", BER),
      ...visitors(4, "old", { country: "DE" }),
      ...visitors(3, "fr", { country: "FR" }),
      ...visitors(2, "none", {}),
    ]);
    const geo = await getGeography(sql, p, DEC, MIN);
    expect(geo.map((c) => [c.code, c.name, c.visitors])).toEqual([
      ["DE", "Germany", 10],
      ["FR", "France", 3],
      [null, UNKNOWN, 2],
    ]);
    expect(geo[0]!.regions).toMatchObject([
      { kind: "named", code: "DE-BE", visitors: 6 },
      { kind: "unknown", code: null, name: UNKNOWN, visitors: 4 },
    ]);
    // A country known only by name has nothing to list beneath it.
    expect(geo[1]!.regions).toEqual([]);
    expect(geo[2]).toMatchObject({ kind: "unknown", regions: [] });
  });

  it("counts a visitor seen in two cities in both, and once in what contains both", async () => {
    await seedPlaces();
    const { p } = await project([...visitors(5, "v", SF), ...visitors(5, "v", LA, "2026-12-05")]);
    const [us] = await getGeography(sql, p, DEC, MIN);
    expect(us).toMatchObject({ visitors: 5, pageviews: 10 });
    expect(us!.regions[0]).toMatchObject({ visitors: 5 });
    expect(us!.regions[0]!.cities.map((c) => c.visitors)).toEqual([5, 5]);
  });

  it("applies the date range", async () => {
    await seedPlaces();
    const { p } = await project(visitors(6, "be", BER, "2026-11-20"));
    expect(await getGeography(sql, p, DEC, MIN)).toEqual([]);
  });
});

describe("place filter", () => {
  async function seeded() {
    await seedPlaces();
    const ctx = await project([
      ...visitors(6, "be", BER),
      { ts: "2026-12-02T10:01:00Z", visitor: "be0", path: "/pricing", ...BER },
      { ts: "2026-12-02T10:00:02Z", visitor: "be0", type: "engagement", seconds: 50, ...BER },
      ...visitors(3, "po", POT),
      ...visitors(7, "sf", SF),
      { ts: "2026-12-02T10:00:02Z", visitor: "sf0", type: "engagement", seconds: 500, ...SF },
    ]);
    const place = async (input: Parameters<typeof resolvePlace>[3]) =>
      resolvePlace(sql, ctx.p, DEC, input, MIN);
    const visible = async (input: Parameters<typeof resolvePlace>[3]) => {
      const r = await place(input);
      if (!r.ok) throw new Error(`expected a visible place, got ${r.reason}`);
      return r.place;
    };
    return { ...ctx, place, visible };
  }

  it("narrows totals, time series, breakdowns and engagement to a country", async () => {
    const t = await seeded();
    const de = await t.visible({ country: "de" });
    expect(de).toMatchObject({ country: "DE", countryName: "Germany", region: null, city: null });
    expect(await getOverview(sql, t.p, DEC, de)).toEqual({
      visitors: 9,
      pageviews: 10,
      sessions: 9,
    });
    expect(await getOverview(sql, t.p, DEC)).toEqual({ visitors: 16, pageviews: 17, sessions: 16 });
    const days = await getTimeseries(sql, t.p, DEC, de);
    expect(days).toHaveLength(10);
    expect(days[1]).toEqual({ day: "2026-12-02", visitors: 9, pageviews: 10 });
    expect(await getBreakdown(sql, t.p, DEC, "page", 10, de)).toEqual([
      { value: "/", visitors: 9, pageviews: 9 },
      { value: "/pricing", visitors: 1, pageviews: 1 },
    ]);
    expect(await getBreakdown(sql, t.p, DEC, "country", 10, de)).toEqual([
      { value: "DE", visitors: 9, pageviews: 10 },
    ]);
    // Only Germany's visible time: the 500 seconds in San Francisco are not in it.
    expect(await getEngagement(sql, t.p, DEC, de)).toMatchObject({
      sessions: 9,
      avgTimeOnSiteSeconds: 50,
    });
  });

  it("narrows to a region and to a city", async () => {
    const t = await seeded();
    const region = await t.visible({ country: "DE", region: "DE-BE" });
    expect(region.region).toEqual({ code: "DE-BE", name: "Berlin" });
    expect((await getOverview(sql, t.p, DEC, region)).visitors).toBe(6);
    const city = await t.visible({
      country: "US",
      region: "US-CA",
      city: String(SAN_FRANCISCO.id),
    });
    expect(city.city).toEqual({ id: SAN_FRANCISCO.id, name: "San Francisco" });
    expect((await getOverview(sql, t.p, DEC, city)).visitors).toBe(7);
    // A city can be asked for without its region.
    const direct = await t.visible({ country: "US", city: String(SAN_FRANCISCO.id) });
    expect((await getOverview(sql, t.p, DEC, direct)).visitors).toBe(7);
  });

  it("refuses a region or city below the minimum, in this range", async () => {
    const t = await seeded();
    expect(await t.place({ country: "DE", region: "DE-BB" })).toEqual({
      ok: false,
      reason: "too_few",
    });
    expect(await t.place({ country: "DE", region: "DE-BB", city: String(POTSDAM.id) })).toEqual({
      ok: false,
      reason: "too_few",
    });
    // Enough visitors overall, but not in the range asked about.
    const november: Range = {
      from: new Date("2026-11-01T00:00:00Z"),
      to: new Date("2026-11-30T00:00:00Z"),
    };
    expect(await resolvePlace(sql, t.p, november, { country: "DE", region: "DE-BE" }, MIN)).toEqual(
      { ok: false, reason: "too_few" },
    );
    // A country is always allowed, even with nobody in it.
    expect((await t.place({ country: "JP" })).ok).toBe(true);
  });

  it("refuses identifiers that are not a known place", async () => {
    const t = await seeded();
    const invalid = { ok: false, reason: "invalid" };
    expect(await t.place({ country: "Germany" })).toEqual(invalid);
    expect(await t.place({ country: "D" })).toEqual(invalid);
    expect(await t.place({ country: "DE", region: "DE-ZZ" })).toEqual(invalid); // not a region we know
    expect(await t.place({ country: "DE", region: "US-CA" })).toEqual(invalid); // another country's
    expect(await t.place({ country: "DE", region: "'; drop table events;--" })).toEqual(invalid);
    expect(await t.place({ country: "DE", city: "Berlin" })).toEqual(invalid);
    expect(await t.place({ country: "DE", city: "999999" })).toEqual(invalid);
    // Berlin is not in France, nor in Brandenburg.
    expect(await t.place({ country: "FR", city: String(BERLIN.id) })).toEqual(invalid);
    expect(await t.place({ country: "DE", region: "DE-BB", city: String(BERLIN.id) })).toEqual(
      invalid,
    );
  });

  it("counts by hand what the filter returns", async () => {
    const t = await seeded();
    const [row] = await sql`
      select count(distinct visitor_id)::int as visitors,
             (count(*) filter (where type = 'pageview'))::int as pageviews
      from events where project_id = ${t.id} and region = 'US-CA' and type <> 'engagement'`;
    const place: VisiblePlace = await t.visible({ country: "US", region: "US-CA" });
    expect(await getOverview(sql, t.p, DEC, place)).toMatchObject(row!);
  });
});
