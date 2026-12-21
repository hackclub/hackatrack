import { describe, expect, it } from "vitest";
import { MAP_STEPS, shadeStep, WORLD_MAP_SVG } from "../src/views/geography.tsx";
import { MAP_HEIGHT, MAP_WIDTH, project as toMap } from "../src/views/projection.ts";
import { WORLD_SHAPES } from "../src/views/world-map.ts";
import {
  BERLIN,
  createProjectVia,
  makeApp,
  SAN_FRANCISCO,
  type SeedEvent,
  seedEvents,
  signIn,
  testConfig,
  useDb,
} from "./helpers.ts";

const sql = useDb();
const RANGE = "from=2026-12-01&to=2026-12-10";
const LOS_ANGELES = { id: 5368361, name: "Los Angeles", lat: 34.05, lon: -118.24 };
const SF = { country: "US", region: "US-CA", cityId: SAN_FRANCISCO.id };
const LA = { country: "US", region: "US-CA", cityId: LOS_ANGELES.id };
const BER = { country: "DE", region: "DE-BE", cityId: BERLIN.id };

const visitors = (
  n: number,
  prefix: string,
  place: Pick<SeedEvent, "country" | "region" | "cityId">,
): SeedEvent[] =>
  Array.from({ length: n }, (_, i) => ({
    ts: `2026-12-02T10:${String(i).padStart(2, "0")}:00Z`,
    visitor: `${prefix}${i}`,
    ...place,
  }));

async function setup(events: SeedEvent[]) {
  const ctx = makeApp(sql);
  const owner = await signIn(ctx.app, ctx.oidc, { sub: "owner", slackId: "U0OWNER01" });
  const id = await createProjectVia(owner, "site");
  await sql`insert into regions (code, name) values ('US-CA', 'California'), ('DE-BE', 'Berlin')`;
  await sql`insert into cities ${sql([
    { ...SAN_FRANCISCO, country: "US", region: "US-CA" },
    { ...LOS_ANGELES, country: "US", region: "US-CA" },
    { ...BERLIN, country: "DE", region: "DE-BE" },
  ])}`;
  await seedEvents(sql, id, events);
  const page = async (path = "") => {
    const res = await owner.get(`/projects/${id}${path}${path.includes("?") ? "&" : "?"}${RANGE}`);
    return { status: res.status, html: await res.text() };
  };
  return { ...ctx, owner, id, page };
}

const STANDARD = [...visitors(7, "sf", SF), ...visitors(3, "la", LA), ...visitors(6, "be", BER)];

/** The bounding box of a generated outline, read back from its relative path. */
function bounds(d: string) {
  let x = 0;
  let y = 0;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [, cmd, args] of d.matchAll(/([Ml])([^Mlz]+)/g)) {
    const [a, b] = (args as string).match(/-?\d+(?:\.\d+)?/g)!.map(Number) as [number, number];
    if (cmd === "M") [x, y] = [a, b];
    else [x, y] = [x + a, y + b];
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

describe("world map outlines", () => {
  const shape = (code: string) => WORLD_SHAPES.find((s) => s.code === code)!;

  it("places a city inside its country, using the projection the outlines were drawn with", () => {
    const cases: [string, number, number][] = [
      ["DE", BERLIN.lat, BERLIN.lon],
      ["US", SAN_FRANCISCO.lat, SAN_FRANCISCO.lon],
      ["AU", -33.87, 151.21], // Sydney
      ["BR", -23.55, -46.63], // São Paulo
      ["JP", 35.68, 139.69], // Tokyo
    ];
    for (const [code, lat, lon] of cases) {
      const [x, y] = toMap(lat, lon);
      const b = bounds(shape(code).d);
      expect(x, code).toBeGreaterThan(b.minX);
      expect(x, code).toBeLessThan(b.maxX);
      expect(y, code).toBeGreaterThan(b.minY);
      expect(y, code).toBeLessThan(b.maxY);
    }
    // And not inside a country it is not in.
    const [bx] = toMap(BERLIN.lat, BERLIN.lon);
    expect(bx).toBeGreaterThan(bounds(shape("PT").d).maxX);
  });

  it("keeps every outline inside the viewBox, with France and Norway under their own codes", () => {
    for (const s of WORLD_SHAPES) {
      const b = bounds(s.d);
      expect(b.minX, s.name).toBeGreaterThanOrEqual(0);
      expect(b.maxX, s.name).toBeLessThanOrEqual(MAP_WIDTH);
      expect(b.minY, s.name).toBeGreaterThanOrEqual(-1);
      expect(b.maxY, s.name).toBeLessThanOrEqual(MAP_HEIGHT + 1);
    }
    expect(shape("FR").name).toBe("France");
    expect(shape("NO").name).toBe("Norway");
    expect(WORLD_SHAPES.some((s) => s.code === "AQ")).toBe(false);
    const codes = WORLD_SHAPES.map((s) => s.code).filter(Boolean);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("is served once as a cacheable image the pages refer to", async () => {
    const res = await makeApp(sql).app.request("/world-map.svg");
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    expect(res.headers.get("cache-control")).toContain("max-age");
    const body = await res.text();
    expect(body).toBe(WORLD_MAP_SVG);
    expect(body).toContain('<path id="DE" d="M');
  });

  it("shades on a logarithmic scale from the lightest step to the darkest", () => {
    expect(shadeStep(0, 1000)).toBe(0);
    expect(shadeStep(1, 1000)).toBe(1);
    expect(shadeStep(1000, 1000)).toBe(MAP_STEPS);
    expect(shadeStep(40, 1000)).toBeGreaterThan(shadeStep(4, 1000));
    expect(shadeStep(1, 1)).toBe(MAP_STEPS);
  });
});

describe("map on the dashboard", () => {
  it("links and titles a country with visitors, and leaves others unlinked", async () => {
    const t = await setup(STANDARD);
    const { html } = await t.page();
    const base = `/projects/${t.id}/places`;
    expect(html).toMatch(
      new RegExp(
        `<a href="${base}/DE\\?from=2026-12-01&(amp;)?to=2026-12-10" class="m[1-5]"[^>]*>` +
          `<title>Germany: 6 visitors, 6 page visits</title><use href="/world-map.svg#DE"`,
      ),
    );
    // The United States has the most visitors, so it gets the darkest step.
    expect(html).toMatch(new RegExp(`<a href="${base}/US\\?[^"]*" class="m${MAP_STEPS}"`));
    // France is drawn, unshaded, and is not a link.
    expect(html).toContain('<g class="m0"><use href="/world-map.svg#FR"');
    expect(html).not.toContain(`${base}/FR`);
  });

  it("marks named cities and shows nothing of a city grouped as Other", async () => {
    const t = await setup(STANDARD);
    const { html } = await t.page();
    expect(html).toMatch(
      new RegExp(
        `<a href="/projects/${t.id}/places/US/US-CA/${SAN_FRANCISCO.id}\\?[^"]*" class="city"[^>]*>` +
          "<title>San Francisco, United States: 7 visitors, 7 page visits</title><circle",
      ),
    );
    expect(html).toContain(`places/DE/DE-BE/${BERLIN.id}`);
    // Los Angeles has three visitors: no marker, no row, no link, no name.
    expect(html).not.toContain("Los Angeles");
    expect(html).not.toContain(String(LOS_ANGELES.id));
    const map = /<div class="map">.*?<\/svg>/s.exec(html)![0];
    expect(map.match(/<circle/g)).toHaveLength(2);
  });

  it("works without scripts: every place is a plain link with a title", async () => {
    const t = await setup(STANDARD);
    const { html } = await t.page();
    const map = /<div class="map">.*?<\/svg>/s.exec(html)![0];
    expect(map).not.toContain("<script");
    expect(map.match(/<a href=/g)).toHaveLength(4); // two countries, two cities
    expect(map.match(/<title>/g)).toHaveLength(4);
  });
});

describe("geography table", () => {
  it("nests regions and cities in rows that open without scripts", async () => {
    const t = await setup(STANDARD);
    const { html } = await t.page();
    const table = /<div class="geo [^"]*">.*?<p class="muted small">/s.exec(html)![0];
    // United States (10) is listed before Germany (6).
    expect(table.indexOf("United States")).toBeLessThan(table.indexOf("Germany"));
    expect(table).toContain("<details><summary");
    expect(table).toMatch(/places\/US\/US-CA\?[^"]*">California</);
    expect(table).toMatch(
      new RegExp(`places/US/US-CA/${SAN_FRANCISCO.id}\\?[^"]*">San Francisco<`),
    );
    // The grouped row is plain text, with its count, and links nowhere.
    expect(table).toMatch(/<span class="muted">Other<\/span><\/span><span class="num">3</);
    expect(html).toContain("fewer than 5");
  });

  it("says so when the range has nothing", async () => {
    const t = await setup(STANDARD);
    const res = await t.owner.get(`/projects/${t.id}?from=2026-11-01&to=2026-11-05`);
    const html = await res.text();
    expect(/<div class="panel" id="geography">.*?<\/div>/s.exec(html)![0]).toContain(
      "Nothing in this range.",
    );
    expect(html).not.toContain('<div class="map">');
  });
});

describe("place overview", () => {
  const withDetail: SeedEvent[] = [
    ...STANDARD,
    { ts: "2026-12-02T10:30:00Z", visitor: "be0", path: "/pricing", ...BER },
    { ts: "2026-12-02T10:00:02Z", visitor: "be0", type: "engagement", seconds: 75, ...BER },
    { ts: "2026-12-02T10:00:00Z", visitor: "sf0", path: "/only-in-california", ...SF },
  ];

  it("shows a country's own totals and breakdowns", async () => {
    const t = await setup(withDetail);
    const { status, html } = await t.page("/places/DE");
    expect(status).toBe(200);
    expect(html).toContain("<h1>Germany</h1>");
    const reports = /<section id="reports">.*<\/section>/s.exec(html)![0];
    expect(reports).toMatch(/<b>6<\/b><span>Visitors<\/span>/);
    expect(reports).toMatch(/<b>7<\/b><span>Page visits<\/span>/);
    expect(reports).toContain("/pricing");
    expect(reports).not.toContain("/only-in-california");
    expect(reports).toMatch(/<b>1m 15s<\/b><span>Time on site<\/span>/);
    // The range links stay on the place.
    expect(html).toContain(`action="/projects/${t.id}/places/DE"`);
  });

  it("shows a region and a city, with the way back up", async () => {
    const t = await setup(withDetail);
    const region = await t.page("/places/US/US-CA");
    expect(region.html).toContain("<h1>California, United States</h1>");
    expect(region.html).toMatch(/<b>10<\/b><span>Visitors<\/span>/);
    const city = await t.page(`/places/US/US-CA/${SAN_FRANCISCO.id}`);
    expect(city.html).toContain("<h1>San Francisco, California, United States</h1>");
    expect(city.html).toMatch(/<b>7<\/b><span>Visitors<\/span>/);
    expect(city.html).toMatch(/places\/US\/US-CA\?[^"]*">California</);
    expect(city.html).toContain("/only-in-california");
    // A city-state is not named twice, and a city can be opened without its region.
    const berlin = await t.page(`/places/DE/-/${BERLIN.id}`);
    expect(berlin.html).toContain("<h1>Berlin, Germany</h1>");
  });

  it("gives no figures for a place below the minimum", async () => {
    const t = await setup(withDetail);
    const { status, html } = await t.page(`/places/US/US-CA/${LOS_ANGELES.id}`);
    expect(status).toBe(200);
    expect(html).toContain("Not enough visitors to report on this place");
    expect(html).not.toContain('<section id="reports">');
    expect(html).not.toContain("Los Angeles");
  });

  it("answers an unknown place, and an invisible project, as not found", async () => {
    const t = await setup(withDetail);
    expect((await t.page("/places/Germany")).status).toBe(404);
    expect((await t.page("/places/ZZ")).status).toBe(404);
    expect((await t.page("/places/QQ")).status).toBe(404);
    // A real country nobody visited from is a page of zeros, not an error.
    expect((await t.page("/places/FR")).status).toBe(200);
    expect((await t.page("/places/DE/DE-ZZ")).status).toBe(404);
    expect((await t.page("/places/DE/DE-BE/abc")).status).toBe(404);

    const stranger = await signIn(t.app, t.oidc, { sub: "stranger" });
    const missing = "00000000-0000-0000-0000-000000000000";
    const hidden = await stranger.get(`/projects/${t.id}/places/DE?${RANGE}`);
    const absent = await stranger.get(`/projects/${missing}/places/DE?${RANGE}`);
    expect(hidden.status).toBe(404);
    expect(await hidden.text()).toBe(await absent.text());
    // And without a session it goes to sign-in like any dashboard page.
    expect((await t.app.request(`/projects/${t.id}/places/DE`)).status).toBe(302);
  });

  it("is identical for the owner and an admin, and explains a bad date", async () => {
    const t = await setup(withDetail);
    const boss = await signIn(t.app, t.oidc, {
      sub: "boss",
      slackId: testConfig.superadminSlackId,
    });
    const url = `/projects/${t.id}/places/DE/DE-BE?${RANGE}`;
    const section = (html: string) => /<section id="reports">.*<\/section>/s.exec(html)![0];
    expect(section(await (await boss.get(url)).text())).toBe(
      section(await (await t.owner.get(url)).text()),
    );
    const bad = await t.owner.get(`/projects/${t.id}/places/DE?from=nope`);
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("YYYY-MM-DD");
  });
});

describe("time on site and visitor lifespan on the dashboard", () => {
  const visit = (visitor: string, seconds?: number): SeedEvent[] => [
    { ts: "2026-12-02T10:00:00Z", visitor },
    ...(seconds
      ? [{ ts: "2026-12-02T10:00:02Z", visitor, type: "engagement" as const, seconds }]
      : []),
  ];
  const stat = (html: string) =>
    /<b>[^<]*<\/b><span>Time on site<\/span>(<small>[^<]*<\/small>)?/.exec(html)![0];

  it("shows measured time with no caveat when every session was measured", async () => {
    const t = await setup([...visit("a", 60), ...visit("b", 120)]);
    const { html } = await t.page();
    expect(stat(html)).toBe("<b>1m 30s</b><span>Time on site</span>");
    expect(html).not.toContain("Average session length");
    expect(html).toMatch(/<b>1m 30s<\/b><span>Median time on site<\/span>/);
  });

  it("says what share was measured when only some sessions were", async () => {
    const t = await setup([
      ...visit("a", 40),
      ...visit("b", 40),
      ...visit("c", 40),
      ...visit("d", 40),
      ...visit("e"),
    ]);
    const { html } = await t.page();
    expect(stat(html)).toBe(
      "<b>40s</b><span>Time on site</span><small>80% of sessions measured</small>",
    );
    expect(html).toContain("It is known for 80% of sessions in this range");
  });

  it("labels the figure an estimate when nothing was measured", async () => {
    const t = await setup([
      { ts: "2026-12-02T10:00:00Z", visitor: "a" },
      { ts: "2026-12-02T10:04:00Z", visitor: "a", path: "/b" },
    ]);
    const { html } = await t.page();
    expect(stat(html)).toBe("<b>4m 0s</b><span>Time on site</span><small>estimate</small>");
    expect(html).toContain("Time on site is an estimate here");
  });

  it("shows how many visitors came back and for how long, with the limits stated", async () => {
    const t = await setup([
      { ts: "2026-12-02T10:00:00Z", visitor: "a" },
      { ts: "2026-12-08T10:00:00Z", visitor: "a" },
      { ts: "2026-12-02T10:00:00Z", visitor: "b" },
      { ts: "2026-12-02T10:00:00Z", visitor: "c" },
      { ts: "2026-12-02T10:00:00Z", visitor: "d" },
    ]);
    const { html } = await t.page();
    expect(html).toMatch(/<b>25%<\/b><span>Visitors who came back on another day<\/span>/);
    expect(html).toMatch(/<b>6 days<\/b><span>Average from first to last visit<\/span>/);
    expect(html).toMatch(/<b>6 days<\/b><span>Median from first to last visit<\/span>/);
    expect(html).toContain("Recent visitors have had less time to return");
    expect(html).toContain("clears their browser storage is counted as new");
  });

  it("renders the same new sections for the owner and an admin", async () => {
    const t = await setup([...STANDARD, ...visit("a", 60)]);
    const boss = await signIn(t.app, t.oidc, {
      sub: "boss",
      slackId: testConfig.superadminSlackId,
    });
    const url = `/projects/${t.id}?${RANGE}`;
    const section = (html: string) => /<section id="reports">.*<\/section>/s.exec(html)![0];
    const ownerHtml = section(await (await t.owner.get(url)).text());
    expect(section(await (await boss.get(url)).text())).toBe(ownerHtml);
    expect(ownerHtml).toContain('id="geography"');
    expect(ownerHtml).toContain('id="time"');
  });
});
