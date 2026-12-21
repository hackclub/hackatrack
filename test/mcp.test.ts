import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import type { Viewer } from "../src/auth/viewer.ts";
import { resolveProject, type VisibleProject } from "../src/projects.ts";
import {
  getBreakdown,
  getCustomEvents,
  getEngagement,
  getGeography,
  getLifespan,
  getOverview,
  getRetention,
  getTimeseries,
  type Range,
} from "../src/reports.ts";
import {
  createProjectVia,
  makeApp,
  ORIGIN,
  seedEvents,
  signIn,
  testConfig,
  useDb,
  type Client as WebClient,
} from "./helpers.ts";

const sql = useDb();
const RANGE: Range = {
  from: new Date("2026-12-01T00:00:00Z"),
  to: new Date("2026-12-11T00:00:00Z"),
};
const DATES = { from: "2026-12-01", to: "2026-12-10" };

type App = ReturnType<typeof makeApp>["app"];

async function tokenFor(c: WebClient) {
  const html = await (await c.post("/tokens", { name: "agent" })).text();
  return /<pre>(pat_[A-Za-z0-9_-]+)<\/pre>/.exec(html)![1]!;
}

/** A real MCP client speaking streamable HTTP to the app, as an agent tool would. */
async function connect(app: App, bearer?: string) {
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      fetch: async (url, init) => app.request(String(url), init),
      requestInit: bearer ? { headers: { authorization: `Bearer ${bearer}` } } : undefined,
    }),
  );
  return client;
}

const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { type: string; text: string }[])[0]!.text;
  return {
    isError: Boolean(res.isError),
    text,
    data: res.structuredContent as Record<string, unknown>,
  };
};

async function world() {
  const ctx = makeApp(sql);
  const owner = await signIn(ctx.app, ctx.oidc, { sub: "owner", slackId: "U0OWNER01" });
  const shared = await createProjectVia(owner, "shared-site", true);
  const hidden = await createProjectVia(owner, "private-site", false);
  await seedEvents(sql, shared, [
    { ts: "2026-12-02T10:00:00Z", visitor: "a", path: "/pricing", country: "US" },
    { ts: "2026-12-02T10:10:00Z", visitor: "a", path: "/about", country: "US" },
    { ts: "2026-12-03T10:00:00Z", visitor: "b", path: "/pricing", country: "DE" },
    { ts: "2026-12-03T10:01:00Z", visitor: "b", type: "custom", name: "signup" },
  ]);
  const [u] = await sql`select id from users where oauth_sub = 'owner'`;
  const viewer: Viewer = {
    id: u!.id,
    sub: "owner",
    email: "",
    name: "",
    slackId: null,
    role: "user",
    isAdmin: false,
    via: "token",
  };
  const project = (await resolveProject(sql, viewer, shared)) as VisibleProject;
  return { ...ctx, owner, shared, hidden, project, token: await tokenFor(owner) };
}

describe("MCP endpoint", () => {
  it("lets a client connect with a token and list only read-only tools", async () => {
    const w = await world();
    const client = await connect(w.app, w.token);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_breakdown",
      "get_custom_events",
      "get_engagement",
      "get_geography",
      "get_lifespan",
      "get_overview",
      "get_retention",
      "get_revenue",
      "get_timeseries",
      "list_projects",
    ]);
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint, t.name).toBe(true);
      expect(t.name).not.toMatch(/create|update|delete|revoke|rotate|set|add|remove/);
    }
  });

  it("rejects a missing token, a revoked token, a write key and a browser session", async () => {
    const w = await world();
    const writeKey = (await sql`select write_key from projects limit 1`)[0]!.write_key as string;
    const tokenId = (await sql`select id from access_tokens`)[0]!.id;
    await w.owner.post(`/tokens/${tokenId}/revoke`);
    for (const bearer of [undefined, w.token, writeKey]) {
      await expect(connect(w.app, bearer)).rejects.toThrow();
    }
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    const anonymous = await w.app.request("/mcp", { method: "POST", headers, body });
    expect(anonymous.status).toBe(401);
    const withCookie = await w.app.request("/mcp", {
      method: "POST",
      headers: { ...headers, cookie: w.owner.cookie },
      body,
    });
    expect(withCookie.status).toBe(401);
  });
});

describe("MCP tools", () => {
  it("lists the user's projects with name and sharing", async () => {
    const w = await world();
    const { data } = await call(await connect(w.app, w.token), "list_projects");
    expect(data.projects).toEqual([
      expect.objectContaining({
        id: w.hidden,
        name: "private-site",
        shared: false,
        owned_by_you: true,
      }),
      expect.objectContaining({
        id: w.shared,
        name: "shared-site",
        shared: true,
        owned_by_you: true,
      }),
    ]);
  });

  it("returns exactly what the report functions return", async () => {
    const w = await world();
    const client = await connect(w.app, w.token);
    const args = { project_id: w.shared, ...DATES };

    const overview = await call(client, "get_overview", args);
    expect(overview.data).toEqual({ ...DATES, ...(await getOverview(sql, w.project, RANGE)) });
    expect(overview.data).toMatchObject({ visitors: 2, pageviews: 3, sessions: 2 });
    expect(JSON.parse(overview.text)).toEqual(overview.data);

    expect((await call(client, "get_timeseries", args)).data.days).toEqual(
      await getTimeseries(sql, w.project, RANGE),
    );
    expect(
      (await call(client, "get_breakdown", { ...args, dimension: "country" })).data.rows,
    ).toEqual(await getBreakdown(sql, w.project, RANGE, "country"));
    expect(
      (await call(client, "get_breakdown", { ...args, dimension: "page", limit: 1 })).data.rows,
    ).toEqual([{ value: "/pricing", visitors: 2, pageviews: 2 }]);
    expect((await call(client, "get_custom_events", args)).data.events).toEqual(
      await getCustomEvents(sql, w.project, RANGE),
    );
    expect((await call(client, "get_engagement", args)).data).toEqual({
      ...DATES,
      ...(await getEngagement(sql, w.project, RANGE)),
    });
    const cohorts = (await call(client, "get_retention", args)).data.cohorts;
    expect(cohorts).toEqual(await getRetention(sql, w.project, RANGE));
    expect(cohorts).toHaveLength(1);
  });

  it("shows the same totals as the dashboard", async () => {
    const w = await world();
    const { data } = await call(await connect(w.app, w.token), "get_overview", {
      project_id: w.shared,
      ...DATES,
    });
    const html = await (
      await w.owner.get(`/projects/${w.shared}?from=${DATES.from}&to=${DATES.to}`)
    ).text();
    const tile = (label: string) =>
      Number(
        new RegExp(`<b>([\\d,]+)</b><span>${label}</span>`).exec(html)![1]!.replaceAll(",", ""),
      );
    expect(tile("Visitors")).toBe(data.visitors);
    expect(tile("Page visits")).toBe(data.pageviews);
    expect(tile("Sessions")).toBe(data.sessions);
  });

  it("returns not-found and no data for a project the user cannot see", async () => {
    const w = await world();
    const stranger = await signIn(w.app, w.oidc, { sub: "stranger" });
    const client = await connect(w.app, await tokenFor(stranger));
    expect((await call(client, "list_projects")).data.projects).toEqual([]);
    for (const id of [w.shared, w.hidden, "00000000-0000-4000-8000-000000000000", "garbage"]) {
      const res = await call(client, "get_overview", { project_id: id });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("was found");
      expect(res.text).not.toMatch(/visitors|shared-site|private-site/);
    }
  });

  it("gives an admin token their own and shared projects, and stops when they are removed", async () => {
    const w = await world();
    const boss = await signIn(w.app, w.oidc, {
      sub: "boss",
      slackId: testConfig.superadminSlackId,
    });
    const admin = await signIn(w.app, w.oidc, { sub: "admin", slackId: "U0ADMIN01" });
    await boss.post("/admin/admins", { slack_id: "U0ADMIN01" });
    const client = await connect(w.app, await tokenFor(admin));

    const listed = (await call(client, "list_projects")).data.projects as { name: string }[];
    expect(listed.map((p) => p.name)).toEqual(["shared-site"]);
    expect((await call(client, "get_overview", { project_id: w.shared, ...DATES })).isError).toBe(
      false,
    );
    expect((await call(client, "get_overview", { project_id: w.hidden, ...DATES })).isError).toBe(
      true,
    );

    await boss.post("/admin/admins/remove", { slack_id: "U0ADMIN01" });
    expect((await call(client, "get_overview", { project_id: w.shared, ...DATES })).isError).toBe(
      true,
    );
  });

  it("explains invalid input and lists what is accepted", async () => {
    const w = await world();
    const client = await connect(w.app, w.token);
    const dimension = await call(client, "get_breakdown", {
      project_id: w.shared,
      dimension: "colour",
    });
    expect(dimension.isError).toBe(true);
    expect(dimension.text).toContain("page, referrer, utm_source, country, device, browser, os");
    const old = await call(client, "get_overview", { project_id: w.shared, from: "2020-01-01" });
    expect(old.isError).toBe(true);
    expect(old.text).toMatch(/retained for 13 months.*earliest accepted date is \d{4}-\d{2}-01/);
    const malformed = await call(client, "get_overview", {
      project_id: w.shared,
      from: "last week",
    });
    expect(malformed.text).toContain("YYYY-MM-DD");
  });
});

describe("MCP geography, lifespan and places", () => {
  const BERLIN_ID = 2950159;
  const POTSDAM_ID = 2852458;

  async function placed() {
    const w = await world();
    await sql`insert into regions (code, name) values ('DE-BE', 'Berlin'), ('DE-BB', 'Brandenburg')`;
    await sql`insert into cities ${sql([
      { id: BERLIN_ID, name: "Berlin", country: "DE", region: "DE-BE", lat: 52.52, lon: 13.4 },
      { id: POTSDAM_ID, name: "Potsdam", country: "DE", region: "DE-BB", lat: 52.4, lon: 13.07 },
    ])}`;
    const from = (n: number, prefix: string, region: string, cityId: number) =>
      Array.from({ length: n }, (_, i) => ({
        ts: `2026-12-04T10:0${i}:00Z`,
        visitor: `${prefix}${i}`,
        path: `/${prefix}`,
        country: "DE",
        region,
        cityId,
      }));
    await seedEvents(sql, w.shared, [
      ...from(6, "berlin", "DE-BE", BERLIN_ID),
      ...from(2, "potsdam", "DE-BB", POTSDAM_ID),
      { ts: "2026-12-08T10:00:00Z", visitor: "berlin0", country: "DE", region: "DE-BE" },
      {
        ts: "2026-12-04T10:00:02Z",
        visitor: "berlin0",
        type: "engagement",
        seconds: 80,
        country: "DE",
        region: "DE-BE",
        cityId: BERLIN_ID,
      },
    ]);
    const client = await connect(w.app, w.token);
    return { ...w, client, args: { project_id: w.shared, ...DATES } };
  }

  it("returns the geography report exactly as the dashboard computes it", async () => {
    const t = await placed();
    const { data } = await call(t.client, "get_geography", t.args);
    expect(data).toEqual({
      ...DATES,
      minVisitors: testConfig.geoMinVisitors,
      countries: JSON.parse(
        JSON.stringify(await getGeography(sql, t.project, RANGE, testConfig.geoMinVisitors)),
      ),
    });
    // Potsdam and its region have two visitors: grouped, never named.
    expect(JSON.stringify(data)).toContain('"kind":"other"');
    expect(JSON.stringify(data)).not.toMatch(/Potsdam|Brandenburg|DE-BB/);
  });

  it("returns visitor lifespan and time on site as the report functions do", async () => {
    const t = await placed();
    expect((await call(t.client, "get_lifespan", t.args)).data).toEqual({
      ...DATES,
      ...(await getLifespan(sql, t.project, RANGE)),
    });
    const engagement = (await call(t.client, "get_engagement", t.args)).data;
    expect(engagement).toEqual({ ...DATES, ...(await getEngagement(sql, t.project, RANGE)) });
    expect(engagement).toMatchObject({ avgTimeOnSiteSeconds: 80, estimated: false });
    expect(engagement.measuredShare).toBeGreaterThan(0);
    expect(engagement.medianTimeOnSiteSeconds).toBe(80);
  });

  it("narrows totals, time series, breakdowns and engagement to a place", async () => {
    const t = await placed();
    const berlin = { ...t.args, country: "DE", region: "DE-BE" };
    const overview = (await call(t.client, "get_overview", berlin)).data;
    expect(overview).toEqual({
      ...DATES,
      place: { country: "DE", region: "DE-BE", city: null, name: "Berlin, Germany" },
      visitors: 6,
      pageviews: 7,
      sessions: 7,
    });
    // The same totals for the whole project are larger.
    expect((await call(t.client, "get_overview", t.args)).data.visitors).toBe(10);
    const days = (await call(t.client, "get_timeseries", { ...t.args, country: "DE" })).data
      .days as { day: string; visitors: number }[];
    expect(days.find((d) => d.day === "2026-12-04")!.visitors).toBe(8);
    expect(days.find((d) => d.day === "2026-12-02")!.visitors).toBe(0);
    const pages = await call(t.client, "get_breakdown", {
      ...t.args,
      dimension: "page",
      country: "DE",
      region: "DE-BE",
      city: BERLIN_ID,
    });
    expect(pages.data.rows).toEqual([{ value: "/berlin", visitors: 6, pageviews: 6 }]);
    expect(pages.data.place).toMatchObject({ city: BERLIN_ID, name: "Berlin, Berlin, Germany" });
    const engagement = await call(t.client, "get_engagement", berlin);
    expect(engagement.data).toMatchObject({ sessions: 7, avgTimeOnSiteSeconds: 80 });
  });

  it("refuses a place below the minimum without giving figures", async () => {
    const t = await placed();
    for (const place of [
      { country: "DE", region: "DE-BB" },
      { country: "DE", region: "DE-BB", city: String(POTSDAM_ID) },
    ]) {
      const res = await call(t.client, "get_overview", { ...t.args, ...place });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("not enough visitors");
      expect(res.text).toContain("at least 5 visitors");
      expect(res.text).not.toMatch(/\b2 visitors|Potsdam|Brandenburg/);
      expect(res.data).toBeUndefined();
    }
  });

  it("describes the accepted form for a place it does not recognise", async () => {
    const t = await placed();
    for (const place of [
      { country: "Germany" },
      { country: "DE", region: "Bavaria" },
      { country: "DE", city: "Berlin" },
      { region: "DE-BE" },
    ]) {
      const res = await call(t.client, "get_engagement", { ...t.args, ...place });
      expect(res.isError, JSON.stringify(place)).toBe(true);
      expect(res.text).toContain("two-letter country code");
    }
  });

  it("applies project visibility before anything about a place", async () => {
    const t = await placed();
    const stranger = await signIn(t.app, t.oidc, { sub: "stranger" });
    const client = await connect(t.app, await tokenFor(stranger));
    for (const tool of ["get_geography", "get_lifespan"]) {
      const res = await call(client, tool, t.args);
      expect(res.isError).toBe(true);
      expect(res.text).toContain("No project with id");
    }
    const narrowed = await call(client, "get_overview", { ...t.args, country: "DE" });
    expect(narrowed.text).toContain("No project with id");
  });
});
