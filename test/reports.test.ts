import { describe, expect, it } from "vitest";
import type { Viewer } from "../src/auth/viewer.ts";
import { resolveProject, type VisibleProject } from "../src/projects.ts";
import {
  DIRECT,
  getBreakdown,
  getCustomEvents,
  getEngagement,
  getOverview,
  getRetention,
  getTimeseries,
  parseRange,
  type Range,
  RangeError_,
  UNKNOWN,
} from "../src/reports.ts";
import {
  createProjectVia,
  makeApp,
  type SeedEvent,
  seedEvents,
  signIn,
  testConfig,
  useDb,
} from "./helpers.ts";

const sql = useDb();
const DEC: Range = { from: new Date("2026-12-01T00:00:00Z"), to: new Date("2026-12-11T00:00:00Z") };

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

describe("date ranges", () => {
  const now = new Date("2026-12-11T15:00:00Z");

  it("defaults to the last 30 days including today, as a half-open UTC interval", () => {
    const r = parseRange(undefined, undefined, 13, now);
    expect(r.from.toISOString()).toBe("2026-11-12T00:00:00.000Z");
    expect(r.to.toISOString()).toBe("2026-12-12T00:00:00.000Z");
  });

  it("treats both given days as inclusive", () => {
    const r = parseRange("2026-12-01", "2026-12-01", 13, now);
    expect(r.to.getTime() - r.from.getTime()).toBe(86_400_000);
  });

  it("explains what is wrong with a bad range", () => {
    expect(() => parseRange("12/01/2026", undefined, 13, now)).toThrow(/YYYY-MM-DD/);
    expect(() => parseRange("2026-02-30", undefined, 13, now)).toThrow(RangeError_);
    expect(() => parseRange("2026-12-05", "2026-12-01", 13, now)).toThrow(/after/);
    expect(() => parseRange("2025-10-31", undefined, 13, now)).toThrow(
      /earliest accepted date is 2025-11-01/,
    );
    expect(parseRange("2025-11-01", undefined, 13, now).from.toISOString()).toContain("2025-11-01");
  });
});

describe("audience totals", () => {
  it("counts unique visitors and page visits", async () => {
    const { p } = await project([
      ...[1, 2, 3, 4, 5].map((m) => ({ ts: `2026-12-02T10:0${m}:00Z`, visitor: "a" })),
      { ts: "2026-12-03T10:00:00Z", visitor: "b" },
      { ts: "2026-12-03T10:01:00Z", visitor: "b", type: "custom" as const, name: "signup" },
    ]);
    expect(await getOverview(sql, p, DEC)).toEqual({ visitors: 2, pageviews: 6, sessions: 2 });
  });

  it("respects the range bounds: from is inclusive, to is exclusive", async () => {
    const { p } = await project([
      { ts: "2026-11-30T23:59:59Z", visitor: "early" },
      { ts: "2026-12-01T00:00:00Z", visitor: "first" },
      { ts: "2026-12-10T23:59:59Z", visitor: "last" },
      { ts: "2026-12-11T00:00:00Z", visitor: "late" },
    ]);
    expect((await getOverview(sql, p, DEC)).visitors).toBe(2);
  });

  it("returns zeros for a range with no events", async () => {
    const { p } = await project();
    expect(await getOverview(sql, p, DEC)).toEqual({ visitors: 0, pageviews: 0, sessions: 0 });
    expect(await getEngagement(sql, p, DEC)).toEqual({
      avgTimeOnSiteSeconds: null,
      medianTimeOnSiteSeconds: null,
      measuredShare: null,
      estimated: false,
      sessions: 0,
      pagesPerSession: null,
      avgSessionSeconds: null,
      singlePageRate: null,
    });
  });

  it("gives one point per day, including days with nothing", async () => {
    const { p } = await project([
      { ts: "2026-12-01T05:00:00Z", visitor: "a" },
      { ts: "2026-12-01T06:00:00Z", visitor: "a" },
      { ts: "2026-12-03T23:30:00Z", visitor: "b" },
    ]);
    const range = { from: new Date("2026-12-01T00:00:00Z"), to: new Date("2026-12-04T00:00:00Z") };
    expect(await getTimeseries(sql, p, range)).toEqual([
      { day: "2026-12-01", visitors: 1, pageviews: 2 },
      { day: "2026-12-02", visitors: 0, pageviews: 0 },
      { day: "2026-12-03", visitors: 1, pageviews: 1 },
    ]);
  });
});

describe("sessions and engagement", () => {
  it("starts a new session after 30 minutes without an event", async () => {
    const { p } = await project([
      { ts: "2026-12-02T10:00:00Z", visitor: "a" },
      { ts: "2026-12-02T10:10:00Z", visitor: "a" },
      { ts: "2026-12-02T11:00:00Z", visitor: "a" },
    ]);
    expect((await getOverview(sql, p, DEC)).sessions).toBe(2);
    const e = await getEngagement(sql, p, DEC);
    expect(e.sessions).toBe(2);
    expect(e.pagesPerSession).toBe(1.5);
    expect(e.avgSessionSeconds).toBe(300); // (600s + 0s) / 2
    expect(e.singlePageRate).toBe(0.5);
  });

  it("keeps a gap of exactly 30 minutes in the same session", async () => {
    const { p } = await project([
      { ts: "2026-12-02T10:00:00Z", visitor: "a" },
      { ts: "2026-12-02T10:30:00Z", visitor: "a" },
      { ts: "2026-12-02T11:00:01Z", visitor: "a" },
    ]);
    expect((await getOverview(sql, p, DEC)).sessions).toBe(2);
  });

  it("reports the share of sessions with exactly one page visit", async () => {
    const events: SeedEvent[] = [];
    for (let i = 0; i < 100; i++) {
      events.push({ ts: "2026-12-02T10:00:00Z", visitor: `v${i}` });
      if (i >= 40) events.push({ ts: "2026-12-02T10:05:00Z", visitor: `v${i}`, path: "/two" });
    }
    const { p } = await project(events);
    const e = await getEngagement(sql, p, DEC);
    expect(e.sessions).toBe(100);
    expect(e.singlePageRate).toBe(0.4);
    expect(e.pagesPerSession).toBe(1.6);
  });
});

describe("breakdowns", () => {
  it("orders pages by visitors, with page visit counts", async () => {
    const { p } = await project([
      { ts: "2026-12-02T10:00:00Z", visitor: "a", path: "/pricing" },
      { ts: "2026-12-02T10:01:00Z", visitor: "a", path: "/pricing" },
      { ts: "2026-12-02T10:00:00Z", visitor: "b", path: "/pricing" },
      { ts: "2026-12-02T10:02:00Z", visitor: "b", path: "/about" },
      { ts: "2026-12-02T10:03:00Z", visitor: "b", type: "custom", name: "click" },
    ]);
    expect(await getBreakdown(sql, p, DEC, "page")).toEqual([
      { value: "/pricing", visitors: 2, pageviews: 3 },
      { value: "/about", visitors: 1, pageviews: 1 },
    ]);
  });

  it("lists countries with an Unknown entry for events without one", async () => {
    const { p } = await project([
      { ts: "2026-12-02T10:00:00Z", visitor: "a", country: "US" },
      { ts: "2026-12-02T10:00:00Z", visitor: "b", country: "US" },
      { ts: "2026-12-02T10:00:00Z", visitor: "c", country: "DE" },
      { ts: "2026-12-02T10:00:00Z", visitor: "d", country: "ES" },
      { ts: "2026-12-02T10:00:00Z", visitor: "e", country: null },
    ]);
    const rows = await getBreakdown(sql, p, DEC, "country");
    expect(rows[0]).toEqual({ value: "US", visitors: 2, pageviews: 2 });
    expect(rows.map((r) => r.value).sort()).toEqual(["DE", "ES", "US", UNKNOWN].sort());
  });

  it("counts a referred visitor under the referrer only, and unreferred ones as direct", async () => {
    const { p } = await project([
      { ts: "2026-12-02T10:00:00Z", visitor: "a", referrer: "news.example.org" },
      { ts: "2026-12-02T10:01:00Z", visitor: "a", referrer: null }, // browsing on after arriving
      { ts: "2026-12-02T10:00:00Z", visitor: "b", referrer: "news.example.org" },
      { ts: "2026-12-02T10:00:00Z", visitor: "c", referrer: null },
    ]);
    expect(await getBreakdown(sql, p, DEC, "referrer")).toEqual([
      { value: "news.example.org", visitors: 2, pageviews: 2 },
      { value: DIRECT, visitors: 1, pageviews: 1 },
    ]);
  });

  it("breaks down by UTM source, device, browser and OS", async () => {
    const { p } = await project([
      {
        ts: "2026-12-02T10:00:00Z",
        visitor: "a",
        utmSource: "hn",
        device: "Mobile",
        browser: "Safari",
        os: "iOS",
      },
      {
        ts: "2026-12-02T10:00:00Z",
        visitor: "b",
        device: "Desktop",
        browser: "Chrome",
        os: "macOS",
      },
      {
        ts: "2026-12-02T10:00:00Z",
        visitor: "c",
        device: "Desktop",
        browser: "Chrome",
        os: "Windows",
      },
    ]);
    expect(await getBreakdown(sql, p, DEC, "utm_source")).toEqual([
      { value: "hn", visitors: 1, pageviews: 1 },
    ]);
    expect((await getBreakdown(sql, p, DEC, "device"))[0]).toEqual({
      value: "Desktop",
      visitors: 2,
      pageviews: 2,
    });
    expect((await getBreakdown(sql, p, DEC, "browser"))[0]!.value).toBe("Chrome");
    expect((await getBreakdown(sql, p, DEC, "os")).map((r) => r.value).sort()).toEqual([
      "Windows",
      "iOS",
      "macOS",
    ]);
  });

  it("counts custom events by occurrences and unique visitors", async () => {
    const events: SeedEvent[] = [];
    for (let i = 0; i < 12; i++) {
      events.push({
        ts: `2026-12-02T10:${10 + i}:00Z`,
        visitor: `v${i % 10}`,
        type: "custom",
        name: "signup",
      });
    }
    events.push({ ts: "2026-12-02T10:00:00Z", visitor: "v0", type: "custom", name: "share" });
    const { p } = await project(events);
    expect(await getCustomEvents(sql, p, DEC)).toEqual([
      { name: "signup", occurrences: 12, visitors: 10 },
      { name: "share", occurrences: 1, visitors: 1 },
    ]);
  });
});

describe("retention", () => {
  // 2026-11-02 and 2026-11-09 are Mondays.
  const now = new Date("2026-11-18T12:00:00Z");
  const range = { from: new Date("2026-11-01T00:00:00Z"), to: new Date("2026-11-19T00:00:00Z") };

  it("shows the share of a weekly cohort that returned the following week", async () => {
    const events: SeedEvent[] = [];
    for (let i = 0; i < 100; i++) {
      events.push({ ts: "2026-11-03T10:00:00Z", visitor: `v${i}` });
      if (i < 25) events.push({ ts: "2026-11-11T10:00:00Z", visitor: `v${i}` });
    }
    const { p } = await project(events);
    const [cohort] = await getRetention(sql, p, range, now);
    expect(cohort!.week).toBe("2026-11-02");
    expect(cohort!.size).toBe(100);
    expect(cohort!.returned[0]).toBe(0.25);
    expect(cohort!.returned[1]).toBe(0); // week 2 has started and nobody came back
  });

  it("marks weeks that have not happened yet as unavailable, not zero", async () => {
    const { p } = await project([
      { ts: "2026-11-03T10:00:00Z", visitor: "a" },
      { ts: "2026-11-10T10:00:00Z", visitor: "b" },
      { ts: "2026-11-17T10:00:00Z", visitor: "c" },
    ]);
    const cohorts = await getRetention(sql, p, range, now);
    expect(cohorts.map((c) => c.week)).toEqual(["2026-11-02", "2026-11-09", "2026-11-16"]);
    expect(cohorts[0]!.returned.slice(0, 4)).toEqual([0, 0, null, null]);
    expect(cohorts[1]!.returned.slice(0, 3)).toEqual([0, null, null]);
    expect(cohorts[2]!.returned.every((r) => r === null)).toBe(true);
  });

  it("does not treat a returning visitor as new when their first visit predates the range", async () => {
    const { p } = await project([
      { ts: "2026-10-06T10:00:00Z", visitor: "old" },
      { ts: "2026-11-03T10:00:00Z", visitor: "old" },
      { ts: "2026-11-03T10:00:00Z", visitor: "new" },
    ]);
    const cohorts = await getRetention(sql, p, range, now);
    expect(cohorts).toHaveLength(1);
    expect(cohorts[0]).toMatchObject({ week: "2026-11-02", size: 1 });
  });
});

describe("isolation and consistency", () => {
  it("never mixes data from two projects of the same owner", async () => {
    const one = await project([{ ts: "2026-12-02T10:00:00Z", visitor: "a", path: "/one" }], "one");
    const otherId = await createProjectVia(one.owner, "two");
    await seedEvents(sql, otherId, [
      { ts: "2026-12-02T10:00:00Z", visitor: "b", path: "/two" },
      { ts: "2026-12-02T10:00:00Z", visitor: "c", path: "/two" },
    ]);
    expect((await getOverview(sql, one.p, DEC)).visitors).toBe(1);
    expect((await getBreakdown(sql, one.p, DEC, "page")).map((r) => r.value)).toEqual(["/one"]);
    const html = await (
      await one.owner.get(`/projects/${one.id}?from=2026-12-01&to=2026-12-10`)
    ).text();
    expect(html).toContain("/one");
    expect(html).not.toContain("/two");
  });

  it("renders identical report sections for the owner and an admin", async () => {
    const t = await project([
      { ts: "2026-12-02T10:00:00Z", visitor: "a", path: "/pricing", country: "US" },
      { ts: "2026-12-03T10:00:00Z", visitor: "b", referrer: "news.example.org" },
    ]);
    const boss = await signIn(t.app, t.oidc, {
      sub: "boss",
      slackId: testConfig.superadminSlackId,
    });
    const url = `/projects/${t.id}?from=2026-12-01&to=2026-12-10`;
    const section = (html: string) => /<section id="reports">.*<\/section>/s.exec(html)![0];
    const ownerHtml = await (await t.owner.get(url)).text();
    const adminHtml = await (await boss.get(url)).text();
    expect(section(adminHtml)).toBe(section(ownerHtml));
    expect(section(ownerHtml)).toContain("/pricing");
    // Only the owner gets the links that change things.
    expect(ownerHtml).toContain(`/projects/${t.id}/settings`);
    expect(adminHtml).not.toContain(`/projects/${t.id}/settings`);
  });

  it("applies the selected date range to every report on the dashboard", async () => {
    const t = await project([
      { ts: "2026-12-02T10:00:00Z", visitor: "a", path: "/in-range" },
      { ts: "2026-11-20T10:00:00Z", visitor: "b", path: "/out-of-range" },
    ]);
    const narrow = await (
      await t.owner.get(`/projects/${t.id}?from=2026-12-01&to=2026-12-10`)
    ).text();
    expect(narrow).toContain("/in-range");
    expect(narrow).not.toContain("/out-of-range");
    const wide = await (
      await t.owner.get(`/projects/${t.id}?from=2026-11-01&to=2026-12-10`)
    ).text();
    expect(wide).toContain("/out-of-range");
    const bad = await t.owner.get(`/projects/${t.id}?from=nope`);
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("YYYY-MM-DD");
  });
});
