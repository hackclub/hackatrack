import type { Sql } from "./db.ts";
import type { VisibleProject } from "./projects.ts";
import {
  type BreakdownRow,
  type Cohort,
  type CustomEventRow,
  type DayPoint,
  DIMENSIONS,
  type Dimension,
  type Engagement,
  type GeoCountry,
  getBreakdown,
  getCustomEvents,
  getEngagement,
  getGeography,
  getLifespan,
  getOverview,
  getRetention,
  getTimeseries,
  type Lifespan,
  type Overview,
  type Range,
} from "./reports.ts";
import { getRevenue, type Revenue } from "./revenue.ts";

/** Countries are reported by `geography`, not as a flat breakdown. */
export type BreakdownDimension = Exclude<Dimension, "country">;
export const BREAKDOWN_DIMENSIONS = DIMENSIONS.filter(
  (d): d is BreakdownDimension => d !== "country",
);

/** Everything the dashboard shows for a project and date range. */
export type Reports = {
  overview: Overview;
  timeseries: DayPoint[];
  breakdowns: Record<BreakdownDimension, BreakdownRow[]>;
  customEvents: CustomEventRow[];
  retention: Cohort[];
  engagement: Engagement;
  geography: GeoCountry[];
  lifespan: Lifespan;
  revenue: Revenue;
};

export type ReportSection = keyof Reports;

export type ReportOptions = {
  /** A region or city is named only with at least this many visitors. */
  minVisitors: number;
  now?: Date;
};

type Loaders = {
  [K in ReportSection]: (
    sql: Sql,
    project: VisibleProject,
    range: Range,
    options: ReportOptions,
  ) => Promise<Reports[K]>;
};

/**
 * One entry per section. The dashboard, the API and its documentation all read their
 * list of reports from here, so a report added here appears in all three.
 */
const LOADERS: Loaders = {
  overview: (sql, project, range) => getOverview(sql, project, range),
  timeseries: (sql, project, range) => getTimeseries(sql, project, range),
  breakdowns: async (sql, project, range) => {
    const lists = await Promise.all(
      BREAKDOWN_DIMENSIONS.map((d) => getBreakdown(sql, project, range, d)),
    );
    return Object.fromEntries(BREAKDOWN_DIMENSIONS.map((d, i) => [d, lists[i]])) as Record<
      BreakdownDimension,
      BreakdownRow[]
    >;
  },
  customEvents: (sql, project, range) => getCustomEvents(sql, project, range),
  retention: (sql, project, range, { now }) => getRetention(sql, project, range, now),
  engagement: (sql, project, range) => getEngagement(sql, project, range),
  geography: (sql, project, range, { minVisitors }) =>
    getGeography(sql, project, range, minVisitors),
  lifespan: (sql, project, range) => getLifespan(sql, project, range),
  revenue: (sql, project, range) => getRevenue(sql, project, range),
};

export const REPORT_SECTIONS = Object.keys(LOADERS) as ReportSection[];

/**
 * Runs the named reports, and only those, for a project the caller has already been
 * checked against. The dashboard asks for every section; the API for the ones requested.
 */
export async function loadReports<K extends ReportSection>(
  sql: Sql,
  project: VisibleProject,
  range: Range,
  sections: readonly K[],
  options: ReportOptions,
): Promise<Pick<Reports, K>> {
  const wanted = [...new Set(sections)];
  const results = await Promise.all(
    wanted.map((section) => LOADERS[section](sql, project, range, options)),
  );
  return Object.fromEntries(wanted.map((section, i) => [section, results[i]])) as unknown as Pick<
    Reports,
    K
  >;
}
