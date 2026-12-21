import { describe, expect, it } from "vitest";
import { z } from "zod";
import { API_BASE, OPERATIONS } from "../src/api/openapi.ts";
import { ErrorSchema, ProjectDetailSchema, ProjectListSchema } from "../src/api/schema.ts";
import type { Viewer } from "../src/auth/viewer.ts";
import { loadConfig } from "../src/config.ts";
import type { Sql } from "../src/db.ts";
import { MemoryRateLimiter } from "../src/ingest/ratelimit.ts";
import { listProjectsOf, resolveProject, type VisibleProject } from "../src/projects.ts";
import { loadReports, REPORT_SECTIONS } from "../src/report-loader.ts";
import { getEngagement, getOverview, getTimeseries, type Range } from "../src/reports.ts";
import { roleFor } from "../src/roles.ts";
import {
  type Client,
  createProjectVia,
  makeApp,
  seedEvents,
  signIn,
  testConfig,
  useDb,
} from "./helpers.ts";

const sql = useDb();
const SUPER = testConfig.superadminSlackId;
const ADMIN = "U0ADMIN001";
/** Shaped like a real Hack Club Auth ID, which has a character that must be URL-encoded. */
const OWNER = "ident!owner01";
const OTHER = "ident!other02";
const DATES = "from=2026-12-01&to=2026-12-10";
const RANGE: Range = {
  from: new Date("2026-12-01T00:00:00Z"),
  to: new Date("2026-12-11T00:00:00Z"),
};

type App = ReturnType<typeof makeApp>["app"];

async function tokenFor(c: Client, name = "script") {
  const html = await (await c.post("/tokens", { name })).text();
  return /<pre>(pat_[A-Za-z0-9_-]+)<\/pre>/.exec(html)![1]!;
}

async function viewerFor(sub: string): Promise<Viewer> {
  const [u] = await sql`select id, email, name, slack_id from users where oauth_sub = ${sub}`;
  const role = await roleFor(sql, testConfig, u!.slack_id);
  return {
    id: u!.id,
    sub,
    email: u!.email,
    name: u!.name,
    slackId: u!.slack_id,
    role,
    isAdmin: role !== "user",
    via: "token",
  };
}

async function world(overrides: Parameters<typeof makeApp>[1] = {}) {
  const ctx = makeApp(sql, overrides);
  const { app, oidc } = ctx;
  const superadmin = await signIn(app, oidc, { sub: "ident!super", slackId: SUPER });
  const owner = await signIn(app, oidc, {
    sub: OWNER,
    slackId: "U0OWNER01",
    name: "Olive Owner",
    email: "olive@owner.test",
  });
  const other = await signIn(app, oidc, { sub: OTHER, slackId: "U0OTHER01" });
  const admin = await signIn(app, oidc, { sub: "ident!admin", slackId: ADMIN });
  await superadmin.post("/admin/admins", { slack_id: ADMIN });
  const shared = await createProjectVia(owner, "shared-site", true);
  const unshared = await createProjectVia(owner, "private-site", false);
  const theirs = await createProjectVia(other, "other-site", true);
  await seedEvents(sql, shared, [
    { ts: "2026-12-02T10:00:00Z", visitor: "a", path: "/pricing", country: "US" },
    { ts: "2026-12-02T10:10:00Z", visitor: "a", path: "/about", country: "US" },
    { ts: "2026-12-02T10:00:02Z", visitor: "a", type: "engagement", seconds: 50 },
    { ts: "2026-12-03T10:00:00Z", visitor: "b", path: "/pricing", country: "DE" },
    { ts: "2026-12-03T10:01:00Z", visitor: "b", type: "custom", name: "signup" },
    { ts: "2026-11-20T10:00:00Z", visitor: "c", path: "/old" },
  ]);
  await seedEvents(sql, unshared, [{ ts: "2026-12-04T10:00:00Z", visitor: "z", path: "/secret" }]);
  const tokens = {
    owner: await tokenFor(owner),
    other: await tokenFor(other),
    admin: await tokenFor(admin),
    superadmin: await tokenFor(superadmin),
  };
  return { ...ctx, superadmin, owner, other, admin, shared, unshared, theirs, tokens };
}

const api = (app: App, path: string, token?: string, init: RequestInit = {}) =>
  app.request(`${API_BASE}${path}`, {
    ...init,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers },
  });
const user = (sub: string) => `/users/${encodeURIComponent(sub)}/projects`;
// biome-ignore lint/suspicious/noExplicitAny: bodies are read loosely here and checked against the strict schemas below
type Loose = any;
const json = async (res: Response) => (await res.json()) as Record<string, Loose>;

describe("listProjectsOf", () => {
  it("applies the visibility rule with the owner filter, for every kind of viewer", async () => {
    const w = await world();
    const names = async (viewerSub: string, ownerSub: string) =>
      (await listProjectsOf(sql, await viewerFor(viewerSub), ownerSub)).map((p) => p.name);
    const cases: [viewer: string, owner: string, expected: string[]][] = [
      [OWNER, OWNER, ["private-site", "shared-site"]],
      [OTHER, OWNER, []],
      ["ident!admin", OWNER, ["shared-site"]],
      ["ident!super", OWNER, ["shared-site"]],
      ["ident!admin", OTHER, ["other-site"]],
      [OWNER, OTHER, []],
      [OWNER, "ident!nobody", []],
      ["ident!super", "ident!nobody", []],
      ["ident!admin", "", []],
    ];
    for (const [viewer, owner, expected] of cases) {
      expect(await names(viewer, owner), `${viewer} asking about ${owner}`).toEqual(expected);
    }
    // What it returns carries the owner's ID and can be handed to the report functions.
    const [project] = await listProjectsOf(sql, await viewerFor("ident!admin"), OWNER);
    expect(project).toMatchObject({ id: w.shared, ownerSub: OWNER });
    expect((await getOverview(sql, project!, RANGE)).visitors).toBe(2);
  });
});

describe("loadReports", () => {
  /** Counts the queries sent through a connection, fragments included. */
  function counting(inner: Sql) {
    let queries = 0;
    const proxy = new Proxy(inner, {
      apply(target, self, args) {
        queries++;
        return Reflect.apply(target as never, self, args);
      },
    }) as Sql;
    return { sql: proxy, count: () => queries };
  }

  it("runs every section for the dashboard and only the named ones otherwise", async () => {
    const w = await world();
    const project = (await resolveProject(sql, await viewerFor(OWNER), w.shared)) as VisibleProject;
    const options = { minVisitors: 5, now: new Date("2026-12-11T00:00:00Z") };

    const all = counting(sql);
    const everything = await loadReports(all.sql, project, RANGE, REPORT_SECTIONS, options);
    expect(Object.keys(everything).sort()).toEqual([...REPORT_SECTIONS].sort());
    expect(REPORT_SECTIONS).toEqual(
      expect.arrayContaining(["overview", "timeseries", "breakdowns", "geography", "lifespan"]),
    );

    const few = counting(sql);
    const subset = await loadReports(few.sql, project, RANGE, ["overview", "timeseries"], options);
    expect(Object.keys(subset).sort()).toEqual(["overview", "timeseries"]);
    expect(few.count()).toBeLessThan(all.count() / 2);

    // Each section is exactly what its report function returns.
    expect(subset.overview).toEqual(await getOverview(sql, project, RANGE));
    expect(subset.timeseries).toEqual(await getTimeseries(sql, project, RANGE));
    expect(everything.engagement).toEqual(await getEngagement(sql, project, RANGE));
    expect(Object.keys(everything.breakdowns)).not.toContain("country");
  });
});

describe("API authentication", () => {
  it("rejects a missing token, a revoked token, a write key and a session cookie alone", async () => {
    const w = await world();
    const [project] = await sql<{ key: string }[]>`
      select write_key as key from projects where id = ${w.shared}`;
    const key = project!.key;
    const revoked = await tokenFor(w.owner, "to-revoke");
    const [row] = await sql<{ id: string }[]>`
      select id from access_tokens where name = 'to-revoke'`;
    const id = row!.id;
    await w.owner.post(`/tokens/${id}/revoke`);

    const attempts: [string, RequestInit][] = [
      ["no credential", {}],
      ["a revoked token", { headers: { authorization: `Bearer ${revoked}` } }],
      ["a write key", { headers: { authorization: `Bearer ${key}` } }],
      ["a made-up token", { headers: { authorization: "Bearer pat_nope" } }],
      ["a session cookie alone", { headers: { cookie: w.owner.cookie } }],
      [
        "a bad token beside a good cookie",
        {
          headers: { authorization: "Bearer pat_nope", cookie: w.owner.cookie },
        },
      ],
    ];
    for (const path of [user(OWNER), `${user(OWNER)}/${w.shared}`]) {
      for (const [label, init] of attempts) {
        const res = await w.app.request(`${API_BASE}${path}`, init);
        expect(res.status, `${label} on ${path}`).toBe(401);
        expect(res.headers.get("www-authenticate")).toContain("Bearer");
        const body = await json(res);
        expect(ErrorSchema.parse(body).error.code).toBe("unauthenticated");
        expect(JSON.stringify(body)).not.toContain("shared-site");
      }
    }
    // The same paths answer a valid token.
    expect((await api(w.app, user(OWNER), w.tokens.owner)).status).toBe(200);
  });

  it("takes the caller from the token only, never from the address", async () => {
    const w = await world();
    // An ordinary user naming the owner, an admin, or the superadmin gets nothing of theirs.
    for (const target of [OWNER, "ident!admin", "ident!super"]) {
      const list = await json(await api(w.app, user(target), w.tokens.other));
      expect(list.projects, target).toEqual([]);
    }
    const res = await api(w.app, `${user(OWNER)}/${w.shared}`, w.tokens.other);
    expect(res.status).toBe(404);
  });

  it("rejects every method that could change data, and changes nothing", async () => {
    const w = await world();
    const before = await sql`select id, name, shared from projects order by id`;
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const path of [user(OWNER), `${user(OWNER)}/${w.shared}`, "/openapi.json"]) {
        const res = await api(w.app, path, w.tokens.owner, {
          method,
          headers: { "content-type": "application/json" },
          body:
            method === "DELETE" ? undefined : JSON.stringify({ name: "changed", shared: false }),
        });
        expect(res.status, `${method} ${path}`).toBe(405);
        expect(res.headers.get("allow")).toBe("GET, HEAD");
        expect(ErrorSchema.parse(await json(res)).error.code).toBe("method_not_allowed");
      }
    }
    expect(await sql`select id, name, shared from projects order by id`).toEqual(before);
  });

  it("answers an unknown API path with the JSON error format", async () => {
    const w = await world();
    const res = await api(w.app, "/nothing-here", w.tokens.owner);
    expect(res.status).toBe(404);
    expect(ErrorSchema.parse(await json(res)).error.code).toBe("not_found");
  });
});

describe("getAllProjects", () => {
  it("lists all of the caller's own projects with totals for the range", async () => {
    const w = await world();
    const res = await api(w.app, `${user(OWNER)}?${DATES}`, w.tokens.owner);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.user).toEqual({ id: OWNER });
    expect(body.range).toEqual({ from: "2026-12-01", to: "2026-12-10" });
    expect(body.projects.map((p: Loose) => [p.name, p.shared, p.totals])).toEqual([
      ["private-site", false, { visitors: 1, pageviews: 1, sessions: 1 }],
      ["shared-site", true, { visitors: 2, pageviews: 3, sessions: 2 }],
    ]);
    expect(body.projects[1].id).toBe(w.shared);
    expect(new Date(body.projects[1].createdAt).toISOString()).toBe(body.projects[1].createdAt);
  });

  it("gives an admin only the shared projects of another user", async () => {
    const w = await world();
    for (const token of [w.tokens.admin, w.tokens.superadmin]) {
      const body = await json(await api(w.app, `${user(OWNER)}?${DATES}`, token));
      expect(body.projects.map((p: Loose) => p.name)).toEqual(["shared-site"]);
      expect(JSON.stringify(body)).not.toContain("private-site");
    }
  });

  it("answers an ordinary user asking about someone else exactly as it does an unknown user", async () => {
    const w = await world();
    const stranger = await api(w.app, `${user(OWNER)}?${DATES}`, w.tokens.other);
    const unknown = await api(w.app, `${user("ident!nobody")}?${DATES}`, w.tokens.other);
    const adminUnknown = await api(w.app, `${user("ident!nobody")}?${DATES}`, w.tokens.admin);
    expect(stranger.status).toBe(200);
    expect(unknown.status).toBe(200);
    const [a, b, c] = [await json(stranger), await json(unknown), await json(adminUnknown)];
    expect(a.projects).toEqual([]);
    // Identical but for the ID the caller sent, which is echoed back.
    expect({ ...a, user: null }).toEqual({ ...b, user: null });
    expect({ ...b }).toEqual({ ...c });
    expect(Object.keys(a)).toEqual(Object.keys(b));
    expect([...stranger.headers.keys()].sort()).toEqual([...unknown.headers.keys()].sort());
  });

  it("uses the last 30 days by default and says so, and explains a bad range", async () => {
    const w = await world();
    const body = await json(await api(w.app, user(OWNER), w.tokens.owner));
    const today = new Date().toISOString().slice(0, 10);
    const start = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
    expect(body.range).toEqual({ from: start, to: today });

    const bad = await api(w.app, `${user(OWNER)}?from=yesterday&to=2026-12-10`, w.tokens.owner);
    expect(bad.status).toBe(400);
    const error = ErrorSchema.parse(await json(bad)).error;
    expect(error.code).toBe("invalid_request");
    expect(error.message).toContain("YYYY-MM-DD");
  });
});

describe("getProjectById", () => {
  const detail = (w: { shared: string }, sub = OWNER, id = w.shared, query = DATES) =>
    `${user(sub)}/${id}?${query}`;

  it("returns the owner their project with every report", async () => {
    const w = await world();
    const res = await api(w.app, detail(w), w.tokens.owner);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.project).toEqual({
      id: w.shared,
      name: "shared-site",
      shared: true,
      createdAt: body.project.createdAt,
      owner: { id: OWNER, name: "Olive Owner" },
    });
    expect(body.range).toEqual({ from: "2026-12-01", to: "2026-12-10" });
    expect(Object.keys(body.reports).sort()).toEqual([...REPORT_SECTIONS].sort());
    // The owner can read their unshared project too.
    const mine = await api(w.app, detail(w, OWNER, w.unshared), w.tokens.owner);
    expect((await json(mine)).reports.overview.visitors).toBe(1);
  });

  it("lets an admin read a shared project under its owner's ID", async () => {
    const w = await world();
    for (const token of [w.tokens.admin, w.tokens.superadmin]) {
      const res = await api(w.app, detail(w), token);
      expect(res.status).toBe(200);
      expect((await json(res)).reports.overview).toEqual({
        visitors: 2,
        pageviews: 3,
        sessions: 2,
      });
    }
  });

  it("answers every way of not being allowed exactly like a project that does not exist", async () => {
    const w = await world();
    const missing = "00000000-0000-0000-0000-000000000000";
    const reference = await api(w.app, detail(w, OWNER, missing), w.tokens.owner);
    expect(reference.status).toBe(404);
    const expected = await reference.text();
    expect(ErrorSchema.parse(JSON.parse(expected)).error.code).toBe("not_found");

    const cases: [string, string, string][] = [
      ["an admin on an unshared project", detail(w, OWNER, w.unshared), w.tokens.admin],
      ["the superadmin on an unshared project", detail(w, OWNER, w.unshared), w.tokens.superadmin],
      ["a visible project under the wrong user", detail(w, OTHER, w.shared), w.tokens.admin],
      ["the owner's project under someone else's ID", detail(w, OTHER, w.shared), w.tokens.owner],
      [
        "a visible project under an unknown user",
        detail(w, "ident!nobody", w.shared),
        w.tokens.admin,
      ],
      ["an ordinary user on another's shared project", detail(w), w.tokens.other],
      [
        "an ordinary user on another's unshared project",
        detail(w, OWNER, w.unshared),
        w.tokens.other,
      ],
      ["a malformed project ID", detail(w, OWNER, "not-a-uuid"), w.tokens.owner],
      ["a missing project as an admin", detail(w, OWNER, missing), w.tokens.admin],
    ];
    for (const [label, path, token] of cases) {
      const res = await api(w.app, path, token);
      expect(res.status, label).toBe(404);
      expect(await res.text(), label).toBe(expected);
    }
  });

  it("returns only the reports asked for", async () => {
    const w = await world();
    const res = await api(
      w.app,
      detail(w, OWNER, w.shared, `${DATES}&include=overview,timeseries`),
      w.tokens.owner,
    );
    const body = await json(res);
    expect(Object.keys(body.reports).sort()).toEqual(["overview", "timeseries"]);
    expect(body.reports.timeseries).toHaveLength(10);
    // Spaces and a repeated name are tolerated.
    const loose = await api(
      w.app,
      detail(w, OWNER, w.shared, `${DATES}&include=lifespan,%20lifespan`),
      w.tokens.owner,
    );
    expect(Object.keys((await json(loose)).reports)).toEqual(["lifespan"]);
  });

  it("rejects an unknown report name with the accepted names", async () => {
    const w = await world();
    const res = await api(
      w.app,
      detail(w, OWNER, w.shared, `${DATES}&include=overview,weather`),
      w.tokens.owner,
    );
    expect(res.status).toBe(400);
    const { code, message } = ErrorSchema.parse(await json(res)).error;
    expect(code).toBe("invalid_request");
    expect(message).toContain('"weather"');
    for (const name of REPORT_SECTIONS) expect(message).toContain(name);
  });

  it("rejects a range that starts before the oldest data kept", async () => {
    const w = await world();
    const res = await api(
      w.app,
      detail(w, OWNER, w.shared, "from=2020-01-01&to=2020-02-01"),
      w.tokens.owner,
    );
    expect(res.status).toBe(400);
    const { code, message } = ErrorSchema.parse(await json(res)).error;
    expect(code).toBe("invalid_request");
    expect(message).toMatch(/\d{4}-\d{2}-\d{2}/);
    // Bad input is reported the same whether or not the project can be seen.
    const hidden = await api(
      w.app,
      detail(w, OWNER, w.unshared, "from=2020-01-01&to=2020-02-01"),
      w.tokens.other,
    );
    expect(hidden.status).toBe(400);
    expect(await hidden.text()).toBe(JSON.stringify({ error: { code, message } }));
  });
});

describe("API responses", () => {
  it("never contain a write key, an email address or a Slack ID", async () => {
    const w = await world();
    const secrets = [
      ...(await sql<{ v: string }[]>`select write_key as v from projects`).map((r) => r.v),
      ...(await sql<{ v: string }[]>`select email as v from users`).map((r) => r.v),
      ...(
        await sql<{ v: string }[]>`select slack_id as v from users where slack_id is not null`
      ).map((r) => r.v),
      "pk_",
      "@",
      ...Object.values(w.tokens),
    ];
    expect(secrets.length).toBeGreaterThan(12);
    const bodies = [
      await api(w.app, `${user(OWNER)}?${DATES}`, w.tokens.owner),
      await api(w.app, `${user(OWNER)}?${DATES}`, w.tokens.admin),
      await api(w.app, `${user(OTHER)}?${DATES}`, w.tokens.superadmin),
      await api(w.app, `${user(OWNER)}/${w.shared}?${DATES}`, w.tokens.owner),
      await api(w.app, `${user(OWNER)}/${w.shared}?${DATES}`, w.tokens.admin),
      await api(w.app, `${user(OWNER)}/${w.unshared}?${DATES}`, w.tokens.owner),
      await api(w.app, `${user(OWNER)}/${w.unshared}?${DATES}`, w.tokens.admin),
    ];
    for (const res of bodies) {
      const text = await res.text();
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
  });

  it("match what the dashboard's report functions return", async () => {
    const w = await world();
    const project = (await resolveProject(sql, await viewerFor(OWNER), w.shared)) as VisibleProject;
    const body = await json(
      await api(w.app, `${user(OWNER)}/${w.shared}?${DATES}`, w.tokens.admin),
    );
    const now = new Date();
    const expected = await loadReports(sql, project, RANGE, REPORT_SECTIONS, {
      minVisitors: testConfig.geoMinVisitors,
      now,
    });
    expect(body.reports).toEqual(JSON.parse(JSON.stringify(expected)));
    expect(body.reports.overview).toEqual(await getOverview(sql, project, RANGE));
    // And the list's totals are the same numbers.
    const list = await json(await api(w.app, `${user(OWNER)}?${DATES}`, w.tokens.admin));
    expect(list.projects[0].totals).toEqual(body.reports.overview);
    // The dashboard page shows them too.
    const html = await (await w.owner.get(`/projects/${w.shared}?${DATES}`)).text();
    expect(html).toMatch(/<b>2<\/b><span>Visitors<\/span>/);
    expect(html).toMatch(/<b>3<\/b><span>Page visits<\/span>/);
  });
});

describe("API access is evaluated on every request", () => {
  it("ends for a removed admin on the next request", async () => {
    const w = await world();
    const path = `${user(OWNER)}/${w.shared}?${DATES}`;
    expect((await api(w.app, path, w.tokens.admin)).status).toBe(200);
    await w.superadmin.post("/admin/admins/remove", { slack_id: ADMIN });
    expect((await api(w.app, path, w.tokens.admin)).status).toBe(404);
    expect(
      (await json(await api(w.app, `${user(OWNER)}?${DATES}`, w.tokens.admin))).projects,
    ).toEqual([]);
  });

  it("ends when the owner stops sharing", async () => {
    const w = await world();
    const path = `${user(OWNER)}/${w.shared}?${DATES}`;
    expect((await api(w.app, path, w.tokens.admin)).status).toBe(200);
    // The settings form sends "shared" only when the box is ticked.
    await w.owner.post(`/projects/${w.shared}/settings`, { name: "shared-site", origins: "" });
    expect((await api(w.app, path, w.tokens.admin)).status).toBe(404);
    expect(
      (await json(await api(w.app, `${user(OWNER)}?${DATES}`, w.tokens.admin))).projects,
    ).toEqual([]);
    // The owner is unaffected.
    expect((await api(w.app, path, w.tokens.owner)).status).toBe(200);
  });
});

describe("API rate limiting", () => {
  it("limits each token separately, says when to retry, and resets with the window", async () => {
    let now = 1_000_000_000_000;
    const limiter = new MemoryRateLimiter(3);
    const w = await world({ apiLimiter: { hit: (key) => limiter.hit(key, now) } });
    const path = `${user(OWNER)}?${DATES}`;
    for (let i = 0; i < 3; i++) expect((await api(w.app, path, w.tokens.owner)).status).toBe(200);

    const limited = await api(w.app, path, w.tokens.owner);
    expect(limited.status).toBe(429);
    const retry = Number(limited.headers.get("retry-after"));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(60);
    const body = await json(limited);
    expect(ErrorSchema.parse(body).error.code).toBe("rate_limited");
    expect(JSON.stringify(body)).not.toContain("shared-site");

    // Another token, and another token of the same user, are still answered.
    expect((await api(w.app, path, w.tokens.admin)).status).toBe(200);
    expect((await api(w.app, path, await tokenFor(w.owner, "second"))).status).toBe(200);

    now += retry * 1000;
    expect((await api(w.app, path, w.tokens.owner)).status).toBe(200);
  });

  it("does not let unauthenticated requests use up anyone's allowance", async () => {
    const limiter = new MemoryRateLimiter(2);
    const hits: string[] = [];
    const w = await world({
      apiLimiter: {
        hit: (key) => {
          hits.push(key);
          return limiter.hit(key);
        },
      },
    });
    const path = `${user(OWNER)}?${DATES}`;
    for (let i = 0; i < 10; i++) {
      expect((await api(w.app, path)).status).toBe(401);
      expect((await api(w.app, path, "pat_guess")).status).toBe(401);
      expect(
        (await w.app.request(`${API_BASE}${path}`, { headers: { cookie: w.owner.cookie } })).status,
      ).toBe(401);
    }
    expect(hits).toEqual([]);
    expect((await api(w.app, path, w.tokens.owner)).status).toBe(200);
    expect((await api(w.app, path, w.tokens.owner)).status).toBe(200);
    expect((await api(w.app, path, w.tokens.owner)).status).toBe(429);
    // The key is the token's ID, never the token.
    expect(new Set(hits).size).toBe(1);
    expect(hits[0]).toMatch(/^\d+$/);
  });

  it("reads its limit from configuration, with a default", () => {
    const base = {
      DATABASE_URL: "postgres://x",
      BASE_URL: "http://localhost:3000",
      HCA_CLIENT_ID: "a",
      HCA_CLIENT_SECRET: "b",
      SUPERADMIN_SLACK_ID: "U1",
    };
    expect(loadConfig(base).apiRateLimitPerMinute).toBe(120);
    expect(loadConfig({ ...base, API_RATE_LIMIT_PER_MINUTE: "30" }).apiRateLimitPerMinute).toBe(30);
    expect(() => loadConfig({ ...base, API_RATE_LIMIT_PER_MINUTE: "0" })).toThrow(
      /API_RATE_LIMIT_PER_MINUTE/,
    );
  });
});

describe("API description", () => {
  type Doc = {
    openapi: string;
    paths: Record<string, Record<string, Loose>>;
    components: { schemas: Record<string, unknown>; securitySchemes: Record<string, Loose> };
  };
  const document = async (app: App) =>
    (await (await app.request(`${API_BASE}/openapi.json`)).json()) as Doc;
  const schemaOf = (doc: Doc, path: string) =>
    doc.paths[path]!.get.responses["200"].content["application/json"].schema;

  it("is public and covers every route under the API path", async () => {
    const w = await world();
    const res = await w.app.request(`${API_BASE}/openapi.json`);
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Doc;
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.components.securitySchemes.token).toMatchObject({ type: "http", scheme: "bearer" });
    expect(Object.keys(doc.paths)).toEqual([
      "/users/{userId}/projects",
      "/users/{userId}/projects/{projectId}",
    ]);
    expect(Object.values(doc.paths).map((p) => p.get.operationId)).toEqual([
      "getAllProjects",
      "getProjectById",
    ]);
    // Every documented operation is served, and nothing else under the path is.
    for (const op of OPERATIONS) {
      const path = op.route
        .replace(":userId", encodeURIComponent(OWNER))
        .replace(":projectId", w.shared);
      expect((await api(w.app, path, w.tokens.owner)).status, op.operationId).toBe(200);
    }
    for (const stray of [
      "/users",
      `/users/${encodeURIComponent(OWNER)}`,
      "/projects",
      `${user(OWNER)}/${w.shared}/reports`,
    ]) {
      expect((await api(w.app, stray, w.tokens.owner)).status, stray).toBe(404);
    }
    // Each operation documents its parameters and errors.
    const get = doc.paths["/users/{userId}/projects/{projectId}"]!.get;
    expect(get.parameters.map((p: Loose) => p.name)).toEqual([
      "userId",
      "projectId",
      "from",
      "to",
      "include",
    ]);
    expect(Object.keys(get.responses)).toEqual(["200", "400", "401", "404", "429"]);
    expect(get["x-codeSamples"][0].source).toContain("Authorization: Bearer");
  });

  it("publishes the schemas the real responses conform to", async () => {
    const w = await world();
    const doc = await document(w.app);
    const strip = (schema: z.ZodType) => {
      const { $schema: _, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
      return JSON.parse(JSON.stringify(rest));
    };
    expect(schemaOf(doc, "/users/{userId}/projects")).toEqual(strip(ProjectListSchema));
    expect(schemaOf(doc, "/users/{userId}/projects/{projectId}")).toEqual(
      strip(ProjectDetailSchema),
    );
    expect(doc.components.schemas.Error).toEqual(strip(ErrorSchema));

    // Strict schemas: a field the route returns but the description omits fails here.
    for (const token of [w.tokens.owner, w.tokens.admin]) {
      const list = await json(await api(w.app, `${user(OWNER)}?${DATES}`, token));
      expect(ProjectListSchema.safeParse(list).error).toBeUndefined();
      const one = await json(await api(w.app, `${user(OWNER)}/${w.shared}?${DATES}`, token));
      expect(ProjectDetailSchema.safeParse(one).error).toBeUndefined();
      expect(one.reports.engagement.avgTimeOnSiteSeconds).toBe(50);
    }
    const part = await json(
      await api(w.app, `${user(OWNER)}/${w.shared}?include=geography`, w.tokens.owner),
    );
    expect(ProjectDetailSchema.safeParse(part).error).toBeUndefined();
    // The examples in the document are valid too.
    for (const op of OPERATIONS)
      expect(op.response.safeParse(op.example.body).error).toBeUndefined();
    // And a response with an extra field would not pass.
    expect(
      ProjectListSchema.safeParse({
        ...(await json(await api(w.app, user(OWNER), w.tokens.owner))),
        writeKey: "x",
      }).success,
    ).toBe(false);
  });
});

describe("API documentation page", () => {
  it("is readable without signing in and covers both operations", async () => {
    const { app } = makeApp(sql);
    const res = await app.request("/docs/api");
    expect(res.status).toBe(200);
    const html = await res.text();
    for (const text of [
      "getAllProjects",
      "getProjectById",
      "Authorization: Bearer pat_your_token",
      `GET ${API_BASE}/users/{userId}/projects/{projectId}`,
      "Who can read what",
      "shared",
      "rate_limited",
      "Retry-After",
      "120 requests a minute",
      `curl &#39;${testConfig.baseUrl}${API_BASE}/users/ident!abc123/projects`,
      `${API_BASE}/openapi.json`,
      "medianLifespanDays",
      "include=overview,timeseries",
    ]) {
      expect(html, text).toContain(text);
    }
    // Every report and every error code in the description appears on the page.
    for (const name of REPORT_SECTIONS) expect(html).toContain(`<code>${name}</code>`);
    for (const code of ["invalid_request", "unauthenticated", "not_found", "method_not_allowed"]) {
      expect(html).toContain(code);
    }
    expect(html).toContain('href="/auth/login"');
  });

  it("is linked from the navigation and keeps a signed-in reader's menu", async () => {
    const w = await world();
    const html = await (await w.owner.get("/docs/api")).text();
    expect(html).toContain('<a href="/docs/api" aria-current="page">');
    expect(html).toContain("Sign out");
    expect(await (await w.owner.get("/")).text()).toContain('href="/docs/api"');
    // A token is not a way into pages: it gets the signed-out page.
    const viaToken = await w.app.request("/docs/api", {
      headers: { authorization: `Bearer ${w.tokens.owner}` },
    });
    expect(await viaToken.text()).not.toContain("Sign out");
  });
});

describe("tokens page", () => {
  it("shows the signed-in user's Hack Club Auth ID, ready to copy, and links to the docs", async () => {
    const w = await world();
    const html = await (await w.owner.get("/tokens")).text();
    expect(html).toContain(`<input type="text" id="hca-id" value="${OWNER}" readonly=""`);
    expect(html).toContain("navigator.clipboard.writeText");
    expect(html).toContain('href="/docs/api"');
    expect(html).toContain(`${API_BASE}/users/${encodeURIComponent(OWNER)}/projects`);
    // Each user sees their own, and it is the ID the API accepts.
    const theirs = await (await w.other.get("/tokens")).text();
    expect(theirs).toContain(`value="${OTHER}"`);
    expect(theirs).not.toContain(OWNER);
    const id = /id="hca-id" value="([^"]+)"/.exec(html)![1]!;
    const list = await json(await api(w.app, user(id), w.tokens.owner));
    expect(list.projects).toHaveLength(2);
  });
});
