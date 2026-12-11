import type { Sql } from "./db.ts";
import type { VisibleProject } from "./projects.ts";

/**
 * Every report takes a VisibleProject, which only resolveProject can produce, so
 * no report can run for a project the requester has not been checked against.
 * The dashboard and the MCP tools call these same functions.
 */

export const SESSION_GAP_MINUTES = 30;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** A half-open UTC interval: from is inclusive, to is exclusive. */
export type Range = { from: Date; to: Date };

export class RangeError_ extends Error {}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

function parseDay(value: string, label: string): Date {
  const d = DAY.test(value) ? new Date(`${value}T00:00:00Z`) : new Date(Number.NaN);
  if (Number.isNaN(d.getTime()) || isoDay(d) !== value) {
    throw new RangeError_(`${label} must be a date in YYYY-MM-DD form, got "${value}".`);
  }
  return d;
}

/** The earliest day reports can cover: the start of the oldest month still retained. */
export function earliestDay(retentionMonths: number, now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - retentionMonths, 1));
}

/**
 * Builds a range from inclusive YYYY-MM-DD days (UTC). With no input it covers the
 * last 30 days including today.
 */
export function parseRange(
  from: string | undefined,
  to: string | undefined,
  retentionMonths: number,
  now = new Date(),
): Range {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const last = to ? parseDay(to, "to") : today;
  const first = from ? parseDay(from, "from") : new Date(last.getTime() - 29 * DAY_MS);
  if (first > last) throw new RangeError_(`from (${isoDay(first)}) is after to (${isoDay(last)}).`);
  const earliest = earliestDay(retentionMonths, now);
  if (first < earliest) {
    throw new RangeError_(
      `from (${isoDay(first)}) is before the oldest data kept. Events are retained for ` +
        `${retentionMonths} months, so the earliest accepted date is ${isoDay(earliest)}.`,
    );
  }
  return { from: first, to: new Date(last.getTime() + DAY_MS) };
}

/** Events in range, each flagged when it starts a new session for its visitor. */
const sessionised = (sql: Sql, project: VisibleProject, range: Range) => sql`
  select visitor_id, ts, type,
         case when ts - lag(ts) over (partition by visitor_id order by ts)
                   <= ${`${SESSION_GAP_MINUTES} minutes`}::interval
              then 0 else 1 end as new_session
  from events
  where project_id = ${project.id} and ts >= ${range.from} and ts < ${range.to}`;

export type Overview = { visitors: number; pageviews: number; sessions: number };

export async function getOverview(
  sql: Sql,
  project: VisibleProject,
  range: Range,
): Promise<Overview> {
  const [row] = await sql<Overview[]>`
    with e as (${sessionised(sql, project, range)})
    select count(distinct visitor_id)::int as visitors,
           (count(*) filter (where type = 'pageview'))::int as pageviews,
           coalesce(sum(new_session), 0)::int as sessions
    from e`;
  return row!;
}

export type DayPoint = { day: string; visitors: number; pageviews: number };

/** One point per UTC day in the range, including days with no events. */
export function getTimeseries(
  sql: Sql,
  project: VisibleProject,
  range: Range,
): Promise<DayPoint[]> {
  return sql<DayPoint[]>`
    with days as (
      select generate_series(${range.from}::timestamptz, ${range.to}::timestamptz - interval '1 day',
                             interval '1 day') as day
    ), counts as (
      select day, count(*)::int as visitors, sum(pageviews)::int as pageviews
      from (
        select date_trunc('day', ts, 'UTC') as day, visitor_id,
               count(*) filter (where type = 'pageview') as pageviews
        from events
        where project_id = ${project.id} and ts >= ${range.from} and ts < ${range.to}
        group by 1, 2
      ) per_visitor
      group by 1
    )
    select to_char(d.day at time zone 'UTC', 'YYYY-MM-DD') as day,
           coalesce(c.visitors, 0) as visitors, coalesce(c.pageviews, 0) as pageviews
    from days d left join counts c on c.day = d.day
    order by d.day`;
}

export const DIMENSIONS = [
  "page",
  "referrer",
  "utm_source",
  "country",
  "device",
  "browser",
  "os",
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export const DIRECT = "Direct / none";
export const UNKNOWN = "Unknown";

export type BreakdownRow = { value: string; visitors: number; pageviews: number };

const COLUMN: Record<Exclude<Dimension, "page" | "referrer" | "utm_source">, string> = {
  country: "country",
  device: "device",
  browser: "browser",
  os: "os",
};

/** Visitor and page visit counts per value of one dimension, most visitors first. */
export function getBreakdown(
  sql: Sql,
  project: VisibleProject,
  range: Range,
  dimension: Dimension,
  limit = 10,
): Promise<BreakdownRow[]> {
  const inRange = sql`project_id = ${project.id} and ts >= ${range.from} and ts < ${range.to}`;
  // Two steps (one row per visitor and value, then one row per value) instead of
  // count(distinct), because Postgres can hash and parallelise this form.
  const perVisitor = sql`visitor_id, count(*) filter (where type = 'pageview') as pageviews`;
  const totals = sql`count(*)::int as visitors, sum(pageviews)::int as pageviews`;
  const tail = sql`group by 1 order by visitors desc, pageviews desc, value limit ${limit}`;

  if (dimension === "page") {
    return sql<BreakdownRow[]>`
      select value, ${totals} from (
        select path as value, ${perVisitor} from events
        where ${inRange} and type = 'pageview' and path is not null group by 1, 2
      ) v ${tail}`;
  }
  if (dimension === "utm_source") {
    return sql<BreakdownRow[]>`
      select value, ${totals} from (
        select utm_source as value, ${perVisitor} from events
        where ${inRange} and utm_source is not null group by 1, 2
      ) v ${tail}`;
  }
  if (dimension === "referrer") {
    // A visitor counts under every site that referred them in the range. Only visitors
    // with no referrer at all are "direct", so browsing around after arriving from
    // another site does not also count them as direct.
    return sql<BreakdownRow[]>`
      with v as (
        select referrer_host, ${perVisitor} from events where ${inRange} group by 1, 2
      ), flagged as (
        select *, bool_or(referrer_host is not null) over (partition by visitor_id) as referred
        from v
      )
      select coalesce(referrer_host, ${DIRECT}) as value, ${totals} from flagged
      where referrer_host is not null or not referred ${tail}`;
  }
  return sql<BreakdownRow[]>`
    select value, ${totals} from (
      select coalesce(${sql(COLUMN[dimension])}, ${UNKNOWN}) as value, ${perVisitor}
      from events where ${inRange} group by 1, 2
    ) v ${tail}`;
}

export type CustomEventRow = { name: string; occurrences: number; visitors: number };

export function getCustomEvents(
  sql: Sql,
  project: VisibleProject,
  range: Range,
  limit = 50,
): Promise<CustomEventRow[]> {
  return sql<CustomEventRow[]>`
    select name, count(*)::int as occurrences, count(distinct visitor_id)::int as visitors
    from events
    where project_id = ${project.id} and ts >= ${range.from} and ts < ${range.to}
      and type = 'custom' and name is not null
    group by 1 order by occurrences desc, name limit ${limit}`;
}

export type Engagement = {
  sessions: number;
  /** Null when the range has no sessions. */
  pagesPerSession: number | null;
  avgSessionSeconds: number | null;
  /** Share of sessions with exactly one page visit, 0 to 1. */
  singlePageRate: number | null;
};

export async function getEngagement(
  sql: Sql,
  project: VisibleProject,
  range: Range,
): Promise<Engagement> {
  const [row] = await sql<Engagement[]>`
    with e as (${sessionised(sql, project, range)}),
    s as (
      select visitor_id, ts, type,
             sum(new_session) over (partition by visitor_id order by ts) as session_no
      from e
    ),
    per_session as (
      select count(*) filter (where type = 'pageview') as pageviews,
             extract(epoch from max(ts) - min(ts)) as seconds
      from s group by visitor_id, session_no
    )
    select count(*)::int as sessions,
           avg(pageviews)::float8 as "pagesPerSession",
           avg(seconds)::float8 as "avgSessionSeconds",
           (count(*) filter (where pageviews = 1))::float8 / nullif(count(*), 0) as "singlePageRate"
    from per_session`;
  return row!;
}

export const RETENTION_WEEKS = 8;
export const MAX_COHORTS = 12;

export type Cohort = {
  /** Monday (UTC) of the week these visitors were first seen. */
  week: string;
  size: number;
  /**
   * returned[k-1] is the share (0 to 1) of the cohort seen again k weeks later,
   * or null when that week has not started yet.
   */
  returned: (number | null)[];
};

const weekStart = (d: Date) => {
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const sinceMonday = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - sinceMonday * DAY_MS);
};

/**
 * Weekly cohorts for visitors whose first-ever visit fell in a week overlapping the
 * range (the most recent MAX_COHORTS of them). "First seen" looks at all retained
 * events, not only those in the range, so a returning visitor is never mistaken for new.
 */
export async function getRetention(
  sql: Sql,
  project: VisibleProject,
  range: Range,
  now = new Date(),
): Promise<Cohort[]> {
  const lastCohort = weekStart(new Date(Math.min(range.to.getTime() - 1, now.getTime())));
  const firstCohort = new Date(
    Math.max(weekStart(range.from).getTime(), lastCohort.getTime() - (MAX_COHORTS - 1) * WEEK_MS),
  );
  if (firstCohort > lastCohort) return [];

  const rows = await sql<{ week: string; k: number; n: number }[]>`
    with first_seen as (
      select visitor_id, date_trunc('week', min(ts), 'UTC') as cohort
      from events where project_id = ${project.id} group by 1
    ), active as (
      select distinct visitor_id, date_trunc('week', ts, 'UTC') as week
      from events where project_id = ${project.id} and ts >= ${firstCohort}
    )
    select to_char(f.cohort at time zone 'UTC', 'YYYY-MM-DD') as week,
           round(extract(epoch from a.week - f.cohort) / 604800)::int as k,
           count(*)::int as n
    from first_seen f join active a using (visitor_id)
    where f.cohort >= ${firstCohort} and f.cohort <= ${lastCohort}
    group by 1, 2`;

  const counts = new Map<string, Map<number, number>>();
  for (const r of rows) {
    if (!counts.has(r.week)) counts.set(r.week, new Map());
    counts.get(r.week)!.set(r.k, r.n);
  }

  const cohorts: Cohort[] = [];
  for (let t = firstCohort.getTime(); t <= lastCohort.getTime(); t += WEEK_MS) {
    const week = isoDay(new Date(t));
    const byWeek = counts.get(week);
    const size = byWeek?.get(0) ?? 0;
    if (size === 0) continue;
    const returned: (number | null)[] = [];
    for (let k = 1; k <= RETENTION_WEEKS; k++) {
      const started = t + k * WEEK_MS <= now.getTime();
      returned.push(started ? (byWeek?.get(k) ?? 0) / size : null);
    }
    cohorts.push({ week, size, returned });
  }
  return cohorts;
}

export async function hasAnyEvents(sql: Sql, project: VisibleProject): Promise<boolean> {
  const [row] = await sql`select 1 from events where project_id = ${project.id} limit 1`;
  return Boolean(row);
}
