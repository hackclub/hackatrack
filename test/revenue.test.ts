import { describe, expect, it } from "vitest";
import { API_BASE } from "../src/api/openapi.ts";
import { ProjectDetailSchema } from "../src/api/schema.ts";
import type { Viewer } from "../src/auth/viewer.ts";
import { resolveProject, type VisibleProject } from "../src/projects.ts";
import type { Range } from "../src/reports.ts";
import {
  currencyDecimals,
  deleteExpiredSales,
  formatMoney,
  getReportedSales,
  getVerifiedRevenue,
} from "../src/revenue.ts";
import { createProjectVia, makeApp, seedEvents, signIn, testConfig, useDb } from "./helpers.ts";

const sql = useDb();
const RANGE: Range = {
  from: new Date("2026-12-01T00:00:00Z"),
  to: new Date("2026-12-11T00:00:00Z"),
};
const DATES = "from=2026-12-01&to=2026-12-10";

async function setup() {
  const ctx = makeApp(sql);
  const owner = await signIn(ctx.app, ctx.oidc, { sub: "owner", slackId: "U0OWNER01" });
  const projectId = await createProjectVia(owner, "shop");
  const otherId = await createProjectVia(owner, "other-shop");
  const keyOf = async (id: string) =>
    (await sql`select write_key from projects where id = ${id}`)[0]!.write_key as string;
  const key = await keyOf(projectId);
  const send = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    ctx.app.request(
      "/ingest",
      {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ key, type: "sale", amount: 1999, currency: "USD", ...body }),
      },
      { incoming: { socket: { remoteAddress: "192.0.2.1" } } },
    );
  const sales = () => sql`select * from reported_sales order by id`;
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
  /** Inserts sales directly, with chosen times. */
  const seedSales = (rows: { ts: string; amount: number; currency: string; id?: string }[]) =>
    sql`insert into reported_sales ${sql(
      rows.map((r) => ({
        project_id: projectId,
        ts: r.ts,
        amount: r.amount,
        currency: r.currency,
        sale_id: r.id ?? null,
      })),
    )}`;
  return { ...ctx, owner, projectId, otherId, key, keyOf, send, sales, project, seedSales };
}

describe("reported_sales table", () => {
  it("rejects a repeated sale ID for a project and allows any number without one", async () => {
    const t = await setup();
    const row = (sale_id: string | null, project_id = t.projectId) => ({
      project_id,
      amount: 500,
      currency: "USD",
      sale_id,
    });
    await sql`insert into reported_sales ${sql(row("order-1"))}`;
    await expect(sql`insert into reported_sales ${sql(row("order-1"))}`).rejects.toThrow(
      /unique|duplicate/i,
    );
    // The same ID in another project is a different sale.
    await sql`insert into reported_sales ${sql(row("order-1", t.otherId))}`;
    await sql`insert into reported_sales ${sql(row(null))}`;
    await sql`insert into reported_sales ${sql(row(null))}`;
    expect(await t.sales()).toHaveLength(4);
    // The database itself refuses nonsense amounts and currencies.
    for (const bad of [
      { ...row(null), amount: 0 },
      { ...row(null), amount: -5 },
      { ...row(null), currency: "usd" },
      { ...row(null), currency: "DOLLARS" },
    ]) {
      await expect(sql`insert into reported_sales ${sql(bad)}`).rejects.toThrow(/check/i);
    }
  });

  it("loses a project's sales when the project is deleted", async () => {
    const t = await setup();
    await t.send({ id: "a" });
    await t.owner.post(`/projects/${t.projectId}/delete`, { confirm: "shop", name: "shop" });
    expect(await sql`select 1 from projects where id = ${t.projectId}`).toHaveLength(0);
    expect(await t.sales()).toHaveLength(0);
  });
});

describe("reporting a sale", () => {
  it("accepts a valid sale, which appears in the project's reported sales and nowhere else", async () => {
    const t = await setup();
    const res = await t.send({ id: "order-42", visitor: "3f9a1c0e7b2d4a58" });
    expect(res.status).toBe(202);
    const [sale] = await t.sales();
    expect(sale).toMatchObject({
      project_id: t.projectId,
      amount: "1999",
      currency: "USD",
      sale_id: "order-42",
      visitor_id: "3f9a1c0e7b2d4a58",
    });
    expect(Date.now() - new Date(sale!.ts).getTime()).toBeLessThan(10_000);
    // It is not an event: no report counts it as a visit.
    expect(await sql`select 1 from events`).toHaveLength(0);
    const report = await getReportedSales(sql, t.project, {
      from: new Date(Date.now() - 86_400_000),
      to: new Date(Date.now() + 86_400_000),
    });
    expect(report.totals).toEqual([{ currency: "USD", sales: 1, total: 1999 }]);
  });

  it("needs no visitor or sale ID, and accepts a lower-case currency", async () => {
    const t = await setup();
    expect((await t.send({ currency: "eur", amount: 3000 })).status).toBe(202);
    expect((await t.send({ currency: "JPY", amount: 1200 })).status).toBe(202);
    expect((await t.sales()).map((s) => [s.currency, s.amount, s.sale_id, s.visitor_id])).toEqual([
      ["EUR", "3000", null, null],
      ["JPY", "1200", null, null],
    ]);
  });

  it("rejects a zero, negative, fractional, missing or absurd amount and stores nothing", async () => {
    const t = await setup();
    for (const amount of [0, -100, 19.99, "1999", null, 1e15]) {
      const res = await t.send({ amount });
      expect(res.status, String(amount)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain("invalid sale: amount");
    }
    const missing = await t.app.request("/ingest", {
      method: "POST",
      body: JSON.stringify({ key: t.key, type: "sale", currency: "USD" }),
    });
    expect(missing.status).toBe(400);
    expect(await t.sales()).toHaveLength(0);
  });

  it("rejects an unrecognised currency and stores nothing", async () => {
    const t = await setup();
    for (const currency of ["XYZ", "DOLLARS", "US", "", "U$D", 840]) {
      const res = await t.send({ currency });
      expect(res.status, String(currency)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain("invalid sale: currency");
    }
    expect(await t.sales()).toHaveLength(0);
  });

  it("counts a sale ID once per project however often it is sent", async () => {
    const t = await setup();
    for (let i = 0; i < 3; i++) expect((await t.send({ id: "order-7" })).status).toBe(202);
    // A retry with a different amount does not change the first.
    expect((await t.send({ id: "order-7", amount: 999_999 })).status).toBe(202);
    expect((await t.sales()).map((s) => [s.sale_id, s.amount])).toEqual([["order-7", "1999"]]);
    // The same ID for another project is its own sale.
    await t.send({ id: "order-7", key: await t.keyOf(t.otherId) });
    expect(await t.sales()).toHaveLength(2);
  });

  it("applies the write key, allowed origins and size limit as for any event", async () => {
    const t = await setup();
    expect((await t.send({ key: "pk_nope" })).status).toBe(401);
    await t.owner.post(`/projects/${t.projectId}/settings`, {
      name: "shop",
      origins: "https://shop.example",
      shared: "on",
    });
    expect((await t.send({}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await t.send({}, { origin: "https://shop.example" })).status).toBe(202);
    expect((await t.send({ id: "x".repeat(101) })).status).toBe(400);
    expect(await t.sales()).toHaveLength(1);
    // Other event types are unchanged: they still need a visitor.
    const event = await t.app.request("/ingest", {
      method: "POST",
      body: JSON.stringify({ key: t.key, type: "pageview" }),
    });
    expect(event.status).toBe(400);
    expect(((await event.json()) as { error: string }).error).toContain("invalid event: visitor");
  });
});

describe("reported sales report", () => {
  const SALES = [
    { ts: "2026-12-02T09:00:00Z", amount: 2000, currency: "USD", id: "a" },
    { ts: "2026-12-02T15:00:00Z", amount: 3000, currency: "USD", id: "b" },
    { ts: "2026-12-03T23:59:59Z", amount: 3000, currency: "EUR", id: "c" },
    { ts: "2026-12-05T00:00:00Z", amount: 1200, currency: "JPY", id: "d" },
    { ts: "2026-11-30T23:59:59Z", amount: 7777, currency: "USD", id: "before" },
    { ts: "2026-12-11T00:00:00Z", amount: 8888, currency: "USD", id: "after" },
  ];

  it("totals each currency separately and per day, within the range only", async () => {
    const t = await setup();
    await t.seedSales(SALES);
    // Another project's sales are not this project's.
    await sql`insert into reported_sales (project_id, ts, amount, currency)
              values (${t.otherId}, '2026-12-02T10:00:00Z', 99999, 'USD')`;
    expect(await getReportedSales(sql, t.project, RANGE)).toEqual({
      totals: [
        { currency: "USD", sales: 2, total: 5000 },
        { currency: "EUR", sales: 1, total: 3000 },
        { currency: "JPY", sales: 1, total: 1200 },
      ],
      days: [
        { day: "2026-12-02", currency: "USD", sales: 2, total: 5000 },
        { day: "2026-12-03", currency: "EUR", sales: 1, total: 3000 },
        { day: "2026-12-05", currency: "JPY", sales: 1, total: 1200 },
      ],
    });
    const empty = { from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-10-08T00:00:00Z") };
    expect(await getReportedSales(sql, t.project, empty)).toEqual({ totals: [], days: [] });
  });

  it("formats amounts by the currency's own smallest unit", () => {
    expect(formatMoney(5000, "USD")).toBe("$50.00");
    expect(formatMoney(3000, "EUR")).toBe("€30.00");
    expect(formatMoney(1200, "JPY")).toBe("¥1,200");
    expect(currencyDecimals("KWD")).toBe(3);
    expect(currencyDecimals("JPY")).toBe(0);
  });

  it("shows the two currencies apart on the dashboard, labelled as not verified", async () => {
    const t = await setup();
    await seedEvents(sql, t.projectId, [{ ts: "2026-12-02T10:00:00Z", visitor: "v" }]);
    await t.seedSales(SALES);
    const html = await (await t.owner.get(`/projects/${t.projectId}?${DATES}`)).text();
    const panel = /<div class="panel" id="reported-sales">.*?<\/p><\/div>/s.exec(html)![0];
    expect(panel).toContain("Self-reported, not verified");
    expect(panel).toContain("Hack a Track has not checked them");
    expect(panel).toMatch(/<b>\$50\.00<\/b><span>USD, from 2 sales<\/span>/);
    expect(panel).toMatch(/<b>€30\.00<\/b><span>EUR, from 1 sale<\/span>/);
    expect(panel).toMatch(/<b>¥1,200<\/b>/);
    // No figure adds currencies together: 50 + 30 does not appear as 80.
    expect(panel).not.toMatch(/80\.00|8,?000/);
    expect(panel).toContain("<td>2026-12-02</td><td>USD</td>");
    expect(panel).not.toContain("77.77");
    // Sales do not count as visits.
    expect(html).toMatch(/<b>1<\/b><span>Visitors<\/span>/);
  });

  it("shows no sales panel for a range without sales", async () => {
    const t = await setup();
    await seedEvents(sql, t.projectId, [{ ts: "2026-12-02T10:00:00Z", visitor: "v" }]);
    const html = await (await t.owner.get(`/projects/${t.projectId}?${DATES}`)).text();
    expect(html).not.toContain('id="reported-sales"');
    expect(html).toContain('id="time"');
  });

  it("gives an admin the same panel for a shared project, and the API the same figures", async () => {
    const t = await setup();
    await seedEvents(sql, t.projectId, [{ ts: "2026-12-02T10:00:00Z", visitor: "v" }]);
    await t.seedSales(SALES);
    const boss = await signIn(t.app, t.oidc, {
      sub: "boss",
      slackId: testConfig.superadminSlackId,
    });
    const section = (html: string) => /<section id="reports">.*<\/section>/s.exec(html)![0];
    const url = `/projects/${t.projectId}?${DATES}`;
    const ownerHtml = section(await (await t.owner.get(url)).text());
    expect(section(await (await boss.get(url)).text())).toBe(ownerHtml);
    expect(ownerHtml).toContain('id="reported-sales"');

    const tokenPage = await (await t.owner.post("/tokens", { name: "s" })).text();
    const token = /<pre>(pat_[A-Za-z0-9_-]+)<\/pre>/.exec(tokenPage)![1]!;
    const res = await t.app.request(
      `${API_BASE}/users/owner/projects/${t.projectId}?${DATES}&include=revenue`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const body = (await res.json()) as { reports: { revenue: unknown } };
    expect(ProjectDetailSchema.safeParse(body).error).toBeUndefined();
    expect(body.reports.revenue).toEqual({
      verified: await getVerifiedRevenue(sql, t.project, RANGE),
      reported: await getReportedSales(sql, t.project, RANGE),
    });
  });
});

describe("reported sales retention", () => {
  it("removes sales older than the retention period and keeps the rest", async () => {
    const t = await setup();
    const now = new Date("2026-12-17T12:00:00Z");
    await t.seedSales([
      { ts: "2025-10-31T23:59:59Z", amount: 100, currency: "USD", id: "old" },
      { ts: "2025-11-01T00:00:00Z", amount: 200, currency: "USD", id: "edge" },
      { ts: "2026-12-10T00:00:00Z", amount: 300, currency: "USD", id: "new" },
    ]);
    // 13 months back from December 2026 is the start of November 2025, as for events.
    expect(await deleteExpiredSales(sql, 13, now)).toBe(1);
    expect((await t.sales()).map((s) => s.sale_id)).toEqual(["edge", "new"]);
    expect(await deleteExpiredSales(sql, 13, now)).toBe(0);
  });
});
