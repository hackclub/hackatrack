import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { API_BASE } from "../src/api/openapi.ts";
import { ProjectDetailSchema, ProjectListSchema } from "../src/api/schema.ts";
import type { Viewer } from "../src/auth/viewer.ts";
import { buildBoards, computeTotals } from "../src/leaderboard.ts";
import { resolveProject, type VisibleProject } from "../src/projects.ts";
import type { Range } from "../src/reports.ts";
import { getReportedSales, getRevenue, getVerifiedRevenue } from "../src/revenue.ts";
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
import { fakeStripeService } from "./stripe-stub.ts";

const sql = useDb();
const RANGE: Range = {
  from: new Date("2026-12-01T00:00:00Z"),
  to: new Date("2026-12-11T00:00:00Z"),
};
const DATES = "from=2026-12-01&to=2026-12-10";

type Payment = {
  id: string;
  ts?: string | Date;
  amount?: number;
  refunded?: number;
  disputed?: number;
  currency?: string;
  rate?: number | null;
};

/** Marks a project as connected and synced, and stores payments as a sync would have. */
async function connectWith(
  projectId: string,
  payments: Payment[],
  syncedAt: Date | null = new Date(),
) {
  await sql`
    insert into stripe_connections (project_id, key_ciphertext, key_last4, last_synced_at)
    values (${projectId}, 'x', '1111', ${syncedAt})
    on conflict (project_id) do update set last_synced_at = excluded.last_synced_at`;
  if (!payments.length) return;
  await sql`insert into stripe_payments ${sql(
    payments.map((p) => ({
      charge_id: p.id,
      project_id: projectId,
      created_at: new Date(p.ts ?? "2026-12-02T10:00:00Z"),
      currency: p.currency ?? "USD",
      amount: p.amount ?? 10_000,
      amount_refunded: p.refunded ?? 0,
      amount_disputed: p.disputed ?? 0,
      usd_rate: p.rate === undefined ? 1 : p.rate,
    })),
  )}`;
}

async function tokenFor(c: WebClient) {
  const html = await (await c.post("/tokens", { name: "agent" })).text();
  return /<pre>(pat_[A-Za-z0-9_-]+)<\/pre>/.exec(html)![1]!;
}

async function setup() {
  const s = fakeStripeService(sql);
  const ctx = makeApp(sql, { stripe: s.stripe });
  const owner = await signIn(ctx.app, ctx.oidc, { sub: "owner", name: "Ada Lovelace" });
  const projectId = await createProjectVia(owner, "secret-shop");
  const otherId = await createProjectVia(owner, "second-shop");
  const privateId = await createProjectVia(owner, "private-shop", false);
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
  const project = (await resolveProject(sql, viewer, projectId)) as VisibleProject;
  const other = (await resolveProject(sql, viewer, otherId)) as VisibleProject;
  return {
    ...ctx,
    ...s,
    owner,
    projectId,
    otherId,
    privateId,
    project,
    other,
    userId: u!.id as string,
  };
}

describe("verified revenue report", () => {
  it("is net of a partial refund and a lost dispute", async () => {
    const t = await setup();
    await connectWith(t.projectId, [
      { id: "ch_plain", amount: 5000 },
      { id: "ch_refunded", amount: 10_000, refunded: 4000 },
      { id: "ch_lost", amount: 3000, disputed: 3000, ts: "2026-12-03T10:00:00Z" },
      // More taken back than was paid cannot push the net below zero.
      { id: "ch_both", amount: 2000, refunded: 1500, disputed: 2000, ts: "2026-12-03T11:00:00Z" },
      { id: "ch_before", amount: 7777, ts: "2026-11-30T23:59:59Z" },
      { id: "ch_after", amount: 8888, ts: "2026-12-11T00:00:00Z" },
    ]);
    // Another project's payments are not this project's.
    await connectWith(t.otherId, [{ id: "ch_other", amount: 99_999 }]);
    const report = await getVerifiedRevenue(sql, t.project, RANGE);
    expect(report).toMatchObject({
      connected: true,
      payments: 4,
      unconverted: 0,
      grossUsd: 20_000,
      refundedUsd: 5500,
      disputedUsd: 3500,
      netUsd: 11_000,
      days: [
        { day: "2026-12-02", payments: 2, netUsd: 11_000 },
        { day: "2026-12-03", payments: 2, netUsd: 0 },
      ],
    });
    expect(new Date(report.lastSyncedAt!).getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it("converts at each payment's own rate and counts what it cannot convert apart", async () => {
    const t = await setup();
    await connectWith(t.projectId, [
      // 100.00 EUR on a day one euro is worth 1.10 dollars.
      { id: "ch_eur", amount: 10_000, currency: "EUR", rate: 1.1 },
      // 1,200 yen: a currency with no smaller unit.
      { id: "ch_jpy", amount: 1200, currency: "JPY", rate: 0.0065 },
      { id: "ch_usd", amount: 2500 },
      { id: "ch_xof", amount: 50_000, currency: "XOF", rate: null },
    ]);
    const report = await getVerifiedRevenue(sql, t.project, RANGE);
    expect(report).toMatchObject({
      payments: 4,
      unconverted: 1,
      grossUsd: 11_000 + 780 + 2500,
      netUsd: 14_280,
    });
    // A later change of rate does not move a stored payment.
    await sql`insert into fx_rates values ('2026-12-02', 'EUR', 2)`;
    expect((await getVerifiedRevenue(sql, t.project, RANGE)).netUsd).toBe(14_280);
  });

  it("is all zeroes and not connected for a project without Stripe", async () => {
    const t = await setup();
    expect(await getVerifiedRevenue(sql, t.project, RANGE)).toEqual({
      connected: false,
      lastSyncedAt: null,
      payments: 0,
      unconverted: 0,
      grossUsd: 0,
      refundedUsd: 0,
      disputedUsd: 0,
      netUsd: 0,
      days: [],
    });
    await connectWith(t.projectId, [], null);
    expect(await getVerifiedRevenue(sql, t.project, RANGE)).toMatchObject({
      connected: true,
      lastSyncedAt: null,
      netUsd: 0,
    });
  });
});

describe("verified revenue on the dashboard", () => {
  const section = (html: string) => /<section id="reports">.*<\/section>/s.exec(html)![0];
  const panel = (html: string) =>
    /<div class="panel" id="verified-revenue">.*?<\/p><\/div>/s.exec(html)?.[0];

  it("shows the figures, the label and the last refresh, the same to owner and admin", async () => {
    const t = await setup();
    await seedEvents(sql, t.projectId, [{ ts: "2026-12-02T10:00:00Z", visitor: "v" }]);
    await connectWith(
      t.projectId,
      [
        { id: "ch_1", amount: 10_000, refunded: 4000 },
        { id: "ch_2", amount: 5000, ts: "2026-12-05T10:00:00Z" },
        { id: "ch_x", amount: 900, currency: "XOF", rate: null },
      ],
      new Date("2026-12-10T08:30:00Z"),
    );
    const boss = await signIn(t.app, t.oidc, {
      sub: "boss",
      slackId: testConfig.superadminSlackId,
    });
    const url = `/projects/${t.projectId}?${DATES}`;
    const ownerHtml = await (await t.owner.get(url)).text();
    const bossHtml = await (await boss.get(url)).text();
    expect(section(bossHtml)).toBe(section(ownerHtml));

    const html = panel(ownerHtml)!;
    expect(html).toContain("Verified by Stripe");
    expect(html).toMatch(/<b>\$110\.00<\/b><span>Net revenue<\/span>/);
    expect(html).toMatch(/<b>\$150\.00<\/b><span>Gross<\/span>/);
    expect(html).toMatch(/<b>\$40\.00<\/b><span>Refunded<\/span>/);
    expect(html).toMatch(/<b>2<\/b><span>Payments<\/span>/);
    expect(html).not.toContain("Disputed");
    expect(html).toContain("<td>2026-12-05</td>");
    expect(html).toContain("Last refreshed 2026-12-10 08:30 UTC.");
    expect(html).toContain("1 payment is in a currency that could not be converted");
    // Connected: nobody is invited to connect.
    expect(ownerHtml).not.toContain('id="connect-stripe"');
    expect(bossHtml).not.toContain('id="connect-stripe"');
    expect(ownerHtml).not.toContain("ch_1");
  });

  it("invites the owner of an unconnected project, and tells others there is none", async () => {
    const t = await setup();
    await seedEvents(sql, t.projectId, [{ ts: "2026-12-02T10:00:00Z", visitor: "v" }]);
    const boss = await signIn(t.app, t.oidc, {
      sub: "boss",
      slackId: testConfig.superadminSlackId,
    });
    const url = `/projects/${t.projectId}?${DATES}`;
    const ownerHtml = await (await t.owner.get(url)).text();
    const bossHtml = await (await boss.get(url)).text();
    expect(panel(ownerHtml)).toBeUndefined();
    expect(ownerHtml).toContain(`href="/projects/${t.projectId}/settings#stripe"`);
    expect(bossHtml).toContain("No verified revenue is available");
    expect(bossHtml).not.toContain("settings#stripe");
    expect(section(bossHtml)).toBe(section(ownerHtml));

    // With verified revenue not configured, the dashboard says nothing about it.
    const plain = makeApp(sql);
    const again = await signIn(plain.app, plain.oidc, { sub: "owner" });
    const html = await (await again.get(url)).text();
    expect(html).not.toContain('id="connect-stripe"');
    expect(html).not.toMatch(/stripe/i);
  });
});

describe("revenue before the first event", () => {
  it("shows revenue for a project that has no traffic yet", async () => {
    const t = await setup();
    await connectWith(t.projectId, [{ id: "ch_1", amount: 10_000, refunded: 4000 }]);
    await sql`insert into reported_sales (project_id, ts, amount, currency)
              values (${t.projectId}, '2026-12-02T10:00:00Z', 4200, 'EUR')`;
    const html = await (await t.owner.get(`/projects/${t.projectId}?${DATES}`)).text();
    expect(html).toContain("Waiting for the first event");
    expect(html).toMatch(/id="verified-revenue".*<b>\$60\.00<\/b><span>Net revenue<\/span>/s);
    expect(html).toMatch(/id="reported-sales".*€42\.00/s);
    // The range can be changed, but there are no events to export.
    expect(html).toContain('name="from"');
    expect(html).not.toContain("export.csv");
    expect(html).not.toContain('id="connect-stripe"');
    // An admin sees the same panels.
    const boss = await signIn(t.app, t.oidc, {
      sub: "boss",
      slackId: testConfig.superadminSlackId,
    });
    const section = (page: string) => /<section id="reports">.*<\/section>/s.exec(page)![0];
    const bossHtml = await (await boss.get(`/projects/${t.projectId}?${DATES}`)).text();
    expect(section(bossHtml)).toBe(section(html));
  });

  it("invites the owner to connect, and shows nothing more, when there is no revenue either", async () => {
    const t = await setup();
    const html = await (await t.owner.get(`/projects/${t.projectId}`)).text();
    expect(html).toContain("Waiting for the first event");
    expect(html).toContain('id="connect-stripe"');
    expect(html).not.toContain('id="verified-revenue"');
    expect(html).not.toContain('<section id="reports">');
    const plain = makeApp(sql);
    const again = await signIn(plain.app, plain.oidc, { sub: "owner" });
    const off = await (await again.get(`/projects/${t.projectId}`)).text();
    expect(off).toContain("Waiting for the first event");
    expect(off).not.toContain('id="connect-stripe"');
  });
});

describe("revenue through MCP and the API", () => {
  it("lists each project's verified revenue in getAllProjects, for what the caller may see", async () => {
    const t = await setup();
    await connectWith(
      t.projectId,
      [
        { id: "ch_1", amount: 10_000, refunded: 2500 },
        { id: "ch_out", amount: 9999, ts: "2026-11-01T00:00:00Z" },
      ],
      new Date("2026-12-10T08:30:00Z"),
    );
    await connectWith(t.privateId, [{ id: "ch_2", amount: 5000 }]);
    // Reported sales are not part of the list's figure.
    await sql`insert into reported_sales (project_id, ts, amount, currency)
              values (${t.otherId}, '2026-12-02T10:00:00Z', 99999, 'USD')`;
    const list = async (who: WebClient) => {
      const res = await t.app.request(`${API_BASE}/users/owner/projects?${DATES}`, {
        headers: { authorization: `Bearer ${await tokenFor(who)}` },
      });
      const body = (await res.json()) as { projects: { name: string; revenue: unknown }[] };
      expect(ProjectListSchema.safeParse(body).error).toBeUndefined();
      return Object.fromEntries(body.projects.map((p) => [p.name, p.revenue]));
    };
    const none = { connected: false, netUsd: 0, payments: 0, lastSyncedAt: null };
    const mine = await list(t.owner);
    expect(mine).toEqual({
      "secret-shop": {
        connected: true,
        netUsd: 7500,
        payments: 1,
        lastSyncedAt: "2026-12-10T08:30:00.000Z",
      },
      "second-shop": none,
      "private-shop": {
        connected: true,
        netUsd: 5000,
        payments: 1,
        lastSyncedAt: expect.any(String),
      },
    });
    // An admin gets the shared projects only, with the same figures.
    const boss = await signIn(t.app, t.oidc, {
      sub: "boss",
      slackId: testConfig.superadminSlackId,
    });
    const theirs = await list(boss);
    expect(Object.keys(theirs).sort()).toEqual(["second-shop", "secret-shop"]);
    expect(theirs["secret-shop"]).toEqual(mine["secret-shop"]);
    // Anyone else gets nothing.
    expect(await list(await signIn(t.app, t.oidc, { sub: "eve" }))).toEqual({});
  });

  async function agent(app: ReturnType<typeof makeApp>["app"], bearer: string) {
    const client = new Client({ name: "test-agent", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
        fetch: async (url, init) => app.request(String(url), init),
        requestInit: { headers: { authorization: `Bearer ${bearer}` } },
      }),
    );
    return client;
  }
  const call = async (client: Client, args: Record<string, unknown>) => {
    const res = await client.callTool({ name: "get_revenue", arguments: args });
    return {
      isError: Boolean(res.isError),
      text: (res.content as { text: string }[])[0]!.text,
      data: res.structuredContent as Record<string, unknown>,
    };
  };

  it("returns the same verified and reported figures as the report functions", async () => {
    const t = await setup();
    await connectWith(t.projectId, [{ id: "ch_1", amount: 10_000, refunded: 2500 }]);
    await sql`insert into reported_sales (project_id, ts, amount, currency)
              values (${t.projectId}, '2026-12-02T10:00:00Z', 4200, 'EUR')`;
    const token = await tokenFor(t.owner);
    const client = await agent(t.app, token);
    const args = { project_id: t.projectId, from: "2026-12-01", to: "2026-12-10" };
    const res = await call(client, args);
    expect(res.isError).toBe(false);
    const expected = {
      verified: await getVerifiedRevenue(sql, t.project, RANGE),
      reported: await getReportedSales(sql, t.project, RANGE),
    };
    expect(res.data).toEqual({ from: "2026-12-01", to: "2026-12-10", ...expected });
    expect(expected.verified.netUsd).toBe(7500);
    expect(expected).toEqual(await getRevenue(sql, t.project, RANGE));

    // The API gives the same, and it fits the published schema.
    const api = await t.app.request(
      `${API_BASE}/users/owner/projects/${t.projectId}?${DATES}&include=revenue`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const body = (await api.json()) as { reports: { revenue: unknown } };
    expect(ProjectDetailSchema.safeParse(body).error).toBeUndefined();
    expect(body.reports.revenue).toEqual(expected);
    // Neither carries the key, the account, or a payment's ID.
    expect(JSON.stringify([res.data, body])).not.toMatch(/ch_1|acct_|rk_live|1111/);
  });

  it("gives a shared project's revenue to an admin's token, and stops when sharing is turned off", async () => {
    const t = await setup();
    await connectWith(t.projectId, [{ id: "ch_1", amount: 10_000, refunded: 2500 }]);
    await connectWith(t.privateId, [{ id: "ch_2", amount: 5000 }]);
    const boss = await signIn(t.app, t.oidc, {
      sub: "boss",
      slackId: testConfig.superadminSlackId,
    });
    const eve = await signIn(t.app, t.oidc, { sub: "eve" });
    const read = async (who: WebClient, id: string, query = DATES) =>
      t.app.request(`${API_BASE}/users/owner/projects/${id}?${query}`, {
        headers: { authorization: `Bearer ${await tokenFor(who)}` },
      });

    // A YSWS backend holding an admin's token reads what the owner chose to share.
    const res = await read(boss, t.projectId);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reports: { revenue: { verified: unknown } } };
    expect(ProjectDetailSchema.safeParse(body).error).toBeUndefined();
    // Revenue comes without asking for it by name, and equals what the owner sees.
    expect(body.reports.revenue.verified).toEqual(await getVerifiedRevenue(sql, t.project, RANGE));
    expect(body.reports.revenue.verified).toMatchObject({ connected: true, netUsd: 7500 });
    expect((await read(boss, t.projectId, `${DATES}&include=revenue`)).status).toBe(200);

    // Not shared: the same 404 as a project that does not exist, for the admin and anyone else.
    expect((await read(boss, t.privateId)).status).toBe(404);
    expect((await read(eve, t.projectId)).status).toBe(404);
    // The owner reads their own, shared or not.
    expect((await read(t.owner, t.privateId)).status).toBe(200);

    // Turning sharing off takes effect on the next request.
    await t.owner.post(`/projects/${t.projectId}/settings`, { name: "secret-shop", origins: "" });
    const after = await read(boss, t.projectId);
    expect(after.status).toBe(404);
    expect(JSON.stringify(await after.json())).not.toMatch(/Usd|7500/);
  });

  it("answers not-found for a project the token's user cannot see", async () => {
    const t = await setup();
    await connectWith(t.privateId, [{ id: "ch_1" }]);
    const boss = await signIn(t.app, t.oidc, {
      sub: "boss",
      slackId: testConfig.superadminSlackId,
    });
    const client = await agent(t.app, await tokenFor(boss));
    const hidden = await call(client, { project_id: t.privateId });
    expect(hidden.isError).toBe(true);
    expect(hidden.text).toContain("No project with id");
    expect(hidden.text).not.toMatch(/usd|verified|payments/i);
    // The shared one is readable by the admin.
    await connectWith(t.projectId, [{ id: "ch_2" }]);
    expect((await call(client, { project_id: t.projectId })).isError).toBe(false);
  });
});

describe("revenue board", () => {
  const HOUR = 3_600_000;
  const recent = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR);
  const optIn = (c: WebClient, on = true, anonymous = false) =>
    c.post("/leaderboard/anonymous", {
      revenue_offered: "1",
      ...(on ? { revenue: "on" } : {}),
      ...(anonymous ? { anonymous: "on" } : {}),
    });
  const revenueOf = async (userId: string) =>
    (await computeTotals(sql)).find((x) => x.userId === userId)?.revenueUsd ?? 0;
  const board = (html: string) => /<h2>Most revenue<\/h2>.*?<\/p><\/div>/s.exec(html)?.[0] ?? "";

  it("adds up a member's projects, net of refunds, in the last 30 days only", async () => {
    const t = await setup();
    await connectWith(t.projectId, [
      { id: "ch_a", amount: 30_000, ts: recent(48) },
      { id: "ch_old", amount: 99_000, ts: recent(31 * 24) },
    ]);
    await connectWith(t.otherId, [{ id: "ch_b", amount: 20_000, ts: recent(72) }]);
    // Off by default: connecting alone lists nobody.
    expect(await revenueOf(t.userId)).toBe(0);
    await optIn(t.owner);
    expect(await revenueOf(t.userId)).toBe(50_000);

    // A refund lowers the figure by the refunded amount.
    await sql`update stripe_payments set amount_refunded = 5000 where charge_id = 'ch_a'`;
    expect(await revenueOf(t.userId)).toBe(45_000);
    // Reported sales never count.
    await sql`insert into reported_sales (project_id, amount, currency) values (${t.projectId}, 9999999, 'USD')`;
    expect(await revenueOf(t.userId)).toBe(45_000);
    // Payments without a rate are left out rather than guessed.
    await connectWith(t.otherId, [
      { id: "ch_x", amount: 70_000, currency: "XOF", rate: null, ts: recent(5) },
    ]);
    expect(await revenueOf(t.userId)).toBe(45_000);

    const boards = await buildBoards(sql, await computeTotals(sql), null);
    expect(boards.find((b) => b.key === "revenue")!.rows).toEqual([
      { rank: 1, value: 450, name: "Ada", isYou: false },
    ]);
  });

  it("lists a member with reported sales only on no revenue board", async () => {
    const t = await setup();
    await connectWith(t.projectId, []);
    await sql`insert into reported_sales (project_id, amount, currency) values (${t.projectId}, 500000, 'USD')`;
    await optIn(t.owner);
    const boards = await buildBoards(sql, await computeTotals(sql), null);
    expect(boards.find((b) => b.key === "revenue")!.rows).toEqual([]);
  });

  it("drops a project that has not been refreshed for a day, and brings it back when it is", async () => {
    const t = await setup();
    await connectWith(t.projectId, [{ id: "ch_a", amount: 30_000, ts: recent(48) }], recent(25));
    await connectWith(t.otherId, [{ id: "ch_b", amount: 20_000, ts: recent(48) }], recent(1));
    await optIn(t.owner);
    expect(await revenueOf(t.userId)).toBe(20_000);
    // Never synced counts as not fresh.
    await sql`update stripe_connections set last_synced_at = null where project_id = ${t.otherId}`;
    expect(await revenueOf(t.userId)).toBe(0);
    await sql`update stripe_connections set last_synced_at = now()`;
    expect(await revenueOf(t.userId)).toBe(50_000);
  });

  it("is opt-in, takes effect on the next load, and honours anonymous mode", async () => {
    const t = await setup();
    await connectWith(t.projectId, [{ id: "ch_secret_1", amount: 123_456, ts: recent(48) }]);
    const page = async (c: WebClient | null = null) =>
      c ? (await c.get("/leaderboard")).text() : (await t.app.request("/leaderboard")).text();

    // Default: the control is offered, unticked, and the board is empty.
    let html = await page(t.owner);
    expect(html).toMatch(/<input type="checkbox" name="revenue"\/>/);
    expect(board(await page())).toContain("No one is on this board yet.");

    await optIn(t.owner);
    html = await page(t.owner);
    expect(html).toMatch(/<input type="checkbox" name="revenue" checked=""\/>/);
    const listed = board(await page());
    expect(listed).toMatch(/<span class="who">Ada<\/span><b>\$1,235<\/b>/);
    // Only a place, a rounded dollar figure and a first name.
    expect(listed).not.toMatch(/Lovelace|secret-shop|ch_secret|acct_|1111|1,234\.56|123,?456/);

    await optIn(t.owner, true, true);
    expect(board(await page())).toMatch(/<span class="who anon">Anonymous<\/span><b>\$1,235<\/b>/);

    await optIn(t.owner, false);
    expect(board(await page())).toContain("No one is on this board yet.");

    // Saving anonymous mode from a page without the control leaves the choice alone.
    await optIn(t.owner);
    await t.owner.post("/leaderboard/anonymous", {});
    expect(await revenueOf(t.userId)).toBe(123_456);
  });

  it("offers the control only to members with a connected project", async () => {
    const t = await setup();
    expect(await (await t.owner.get("/leaderboard")).text()).not.toContain('name="revenue"');
    // Asking anyway changes nothing.
    await optIn(t.owner);
    const [u] = await sql`select leaderboard_revenue from users where id = ${t.userId}`;
    expect(u!.leaderboard_revenue).toBe(false);
    await connectWith(t.projectId, []);
    expect(await (await t.owner.get("/leaderboard")).text()).toContain('name="revenue"');
  });

  it("has no revenue board when verified revenue is not configured", async () => {
    const t = await setup();
    await connectWith(t.projectId, [{ id: "ch_a", amount: 30_000, ts: recent(48) }]);
    await optIn(t.owner);
    const plain = makeApp(sql);
    const html = await (await plain.app.request("/leaderboard")).text();
    expect(html).not.toContain("Most revenue");
    expect(await (await plain.app.request("/")).text()).not.toContain("Most revenue");
    expect(await (await t.app.request("/")).text()).toContain("Most revenue");
  });
});
