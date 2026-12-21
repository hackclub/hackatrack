import { Hono } from "hono";
import type { Deps } from "../app.ts";
import { type Env, requireSession, requireViewer } from "../auth/viewer.ts";
import type { Sql } from "../db.ts";
import { exportCsv } from "../export.ts";
import { resolveProject, type VisibleProject } from "../projects.ts";
import { loadReports, REPORT_SECTIONS } from "../report-loader.ts";
import {
  type BreakdownRow,
  earliestDay,
  getBreakdown,
  getEngagement,
  getOverview,
  getTimeseries,
  hasAnyEvents,
  isoDay,
  parseRange,
  type Range,
  RangeError_,
  resolvePlace,
  type VisiblePlace,
} from "../reports.ts";
import { DashboardPage } from "../views/dashboard.tsx";
import { NotFound } from "../views/pages.tsx";
import {
  PLACE_DIMENSIONS,
  type PlaceData,
  type PlaceDimension,
  PlacePage,
} from "../views/place.tsx";

/** The dashboard's reports narrowed to one place. */
export async function loadPlace(
  sql: Sql,
  project: VisibleProject,
  range: Range,
  place: VisiblePlace,
): Promise<PlaceData> {
  const [overview, timeseries, engagement, ...lists] = await Promise.all([
    getOverview(sql, project, range, place),
    getTimeseries(sql, project, range, place),
    getEngagement(sql, project, range, place),
    ...PLACE_DIMENSIONS.map((d) => getBreakdown(sql, project, range, d, 10, place)),
  ]);
  const breakdowns = Object.fromEntries(PLACE_DIMENSIONS.map((d, i) => [d, lists[i]])) as Record<
    PlaceDimension,
    BreakdownRow[]
  >;
  return { overview, timeseries, breakdowns, engagement };
}

export function reportRoutes(deps: Deps) {
  const { sql, config } = deps;
  const app = new Hono<Env>();

  app.get("/projects/:id{[0-9a-fA-F-]{36}}", requireSession(deps), async (c) => {
    const viewer = c.var.viewer;
    const project = await resolveProject(sql, viewer, c.req.param("id"));
    if (!project) return c.html(<NotFound viewer={viewer} />, 404);

    const now = new Date();
    const page = {
      viewer,
      baseUrl: config.baseUrl,
      project,
      now,
      minVisitors: config.geoMinVisitors,
      stripeEnabled: deps.stripe !== null,
    };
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
      // No traffic yet, but the project may already be earning.
      const { revenue } = await loadReports(sql, project, range, ["revenue"], {
        minVisitors: config.geoMinVisitors,
        now,
      });
      return c.html(<DashboardPage {...page} range={range} data={null} revenue={revenue} />);
    }
    const data = await loadReports(sql, project, range, REPORT_SECTIONS, {
      minVisitors: config.geoMinVisitors,
      now,
    });
    return c.html(<DashboardPage {...page} range={range} data={data} />);
  });

  // A country, a region within it, or a city. "-" stands for a city with no region.
  const PROJECT = "/projects/:id{[0-9a-fA-F-]{36}}/places";
  for (const path of [
    `${PROJECT}/:country`,
    `${PROJECT}/:country/:region`,
    `${PROJECT}/:country/:region/:city`,
  ]) {
    app.get(path, requireSession(deps), async (c) => {
      const viewer = c.var.viewer;
      const project = await resolveProject(sql, viewer, c.req.param("id") ?? "");
      if (!project) return c.html(<NotFound viewer={viewer} />, 404);

      const params = c.req.param() as { country: string; region?: string; city?: string };
      const input = {
        country: params.country,
        region: params.region && params.region !== "-" ? params.region : undefined,
        city: params.city,
      };
      const requested = [params.country, params.region, params.city]
        .filter((p): p is string => !!p)
        .map(encodeURIComponent)
        .join("/");
      const now = new Date();
      const page = {
        viewer,
        project,
        now,
        path: requested,
        minVisitors: config.geoMinVisitors,
      };

      let range: Range;
      let rangeError: string | undefined;
      try {
        range = parseRange(c.req.query("from"), c.req.query("to"), config.retentionMonths, now);
      } catch (err) {
        if (!(err instanceof RangeError_)) throw err;
        range = parseRange(undefined, undefined, config.retentionMonths, now);
        rangeError = err.message;
      }
      const resolved = await resolvePlace(sql, project, range, input, config.geoMinVisitors);
      if (!resolved.ok && resolved.reason === "invalid") {
        return c.html(<NotFound viewer={viewer} />, 404);
      }
      const place = resolved.ok ? resolved.place : null;
      if (rangeError) {
        return c.html(
          <PlacePage {...page} place={place} range={range} data={null} error={rangeError} />,
          400,
        );
      }
      const data = place ? await loadPlace(sql, project, range, place) : null;
      return c.html(<PlacePage {...page} place={place} range={range} data={data} />);
    });
  }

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
