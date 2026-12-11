import { Hono } from "hono";
import type { Deps } from "../app.ts";
import { type Env, requireSession, requireViewer } from "../auth/viewer.ts";
import type { Sql } from "../db.ts";
import { exportCsv } from "../export.ts";
import { resolveProject, type VisibleProject } from "../projects.ts";
import {
  DIMENSIONS,
  type Dimension,
  earliestDay,
  getBreakdown,
  getCustomEvents,
  getEngagement,
  getOverview,
  getRetention,
  getTimeseries,
  hasAnyEvents,
  isoDay,
  parseRange,
  type Range,
  RangeError_,
} from "../reports.ts";
import { type DashboardData, DashboardPage } from "../views/dashboard.tsx";
import { NotFound } from "../views/pages.tsx";

export async function loadDashboard(
  sql: Sql,
  project: VisibleProject,
  range: Range,
  now = new Date(),
): Promise<DashboardData> {
  const [overview, timeseries, customEvents, retention, engagement, ...lists] = await Promise.all([
    getOverview(sql, project, range),
    getTimeseries(sql, project, range),
    getCustomEvents(sql, project, range),
    getRetention(sql, project, range, now),
    getEngagement(sql, project, range),
    ...DIMENSIONS.map((d) => getBreakdown(sql, project, range, d)),
  ]);
  const breakdowns = Object.fromEntries(DIMENSIONS.map((d, i) => [d, lists[i]])) as Record<
    Dimension,
    DashboardData["breakdowns"][Dimension]
  >;
  return { overview, timeseries, breakdowns, customEvents, retention, engagement };
}

export function reportRoutes(deps: Deps) {
  const { sql, config } = deps;
  const app = new Hono<Env>();

  app.get("/projects/:id{[0-9a-fA-F-]{36}}", requireSession(deps), async (c) => {
    const viewer = c.var.viewer;
    const project = await resolveProject(sql, viewer, c.req.param("id"));
    if (!project) return c.html(<NotFound viewer={viewer} />, 404);

    const now = new Date();
    const page = { viewer, baseUrl: config.baseUrl, project, now };
    let range: Range;
    try {
      range = parseRange(c.req.query("from"), c.req.query("to"), config.retentionMonths, now);
    } catch (err) {
      if (!(err instanceof RangeError_)) throw err;
      const fallback = parseRange(undefined, undefined, config.retentionMonths, now);
      return c.html(
        <DashboardPage {...page} range={fallback} data={null} error={err.message} />,
        400,
      );
    }
    if (!(await hasAnyEvents(sql, project))) {
      return c.html(<DashboardPage {...page} range={range} data={null} />);
    }
    const data = await loadDashboard(sql, project, range, now);
    return c.html(<DashboardPage {...page} range={range} data={data} />);
  });

  // Session or personal access token, so exports can be scripted.
  app.get("/projects/:id/export.csv", requireViewer(deps), async (c) => {
    const project = await resolveProject(sql, c.var.viewer, c.req.param("id"));
    if (!project) return c.json({ error: "not found" }, 404);

    const now = new Date();
    let range: Range;
    try {
      // With no dates, export everything that is retained.
      const from = c.req.query("from") ?? isoDay(earliestDay(config.retentionMonths, now));
      range = parseRange(from, c.req.query("to"), config.retentionMonths, now);
    } catch (err) {
      if (!(err instanceof RangeError_)) throw err;
      return c.json({ error: err.message }, 400);
    }
    const filename = `${project.name.replace(/[^A-Za-z0-9._-]+/g, "-") || "project"}-events.csv`;
    return new Response(exportCsv(sql, project, range), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      },
    });
  });

  return app;
}
