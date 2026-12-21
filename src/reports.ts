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

/**
 * True for events that count as activity. Engagement events only carry how long a
 * page was visible: they are not page visits, must not start a session, and must
 * not make a visitor count anywhere they have no other event. Every query that
 * counts visitors, page visits or sessions applies this.
 */
export const countable = (sql: Sql) => sql`type <> 'engagement'`;

declare const placeBrand: unique symbol;

/**
 * A place reports may be narrowed to. Only resolvePlace produces one, after checking
 * that a region or city has enough visitors to be reported on by name.
 */
export type VisiblePlace = {
  country: string;
  countryName: string;
  region: { code: string; name: string } | null;
  city: { id: number; name: string } | null;
  readonly [placeBrand]: true;
};

const inPlace = (sql: Sql, place?: VisiblePlace) => {
  if (!place) return sql``;
  return sql`and country = ${place.country}
    ${place.region ? sql`and region = ${place.region.code}` : sql``}
    ${place.city ? sql`and city_id = ${place.city.id}` : sql``}`;
};

/** Countable events in range, each flagged when it starts a new session for its visitor. */
const sessionised = (sql: Sql, project: VisibleProject, range: Range, place?: VisiblePlace) => sql`
  select visitor_id, ts, type,
         case when ts - lag(ts) over (partition by visitor_id order by ts)
                   <= ${`${SESSION_GAP_MINUTES} minutes`}::interval
              then 0 else 1 end as new_session
  from events
  where project_id = ${project.id} and ts >= ${range.from} and ts < ${range.to}
    and ${countable(sql)} ${inPlace(sql, place)}`;

export type Overview = { visitors: number; pageviews: number; sessions: number };

export async function getOverview(
  sql: Sql,
  project: VisibleProject,
  range: Range,
  place?: VisiblePlace,
): Promise<Overview> {
  const [row] = await sql<Overview[]>`
    with e as (${sessionised(sql, project, range, place)})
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
  place?: VisiblePlace,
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
          and ${countable(sql)} ${inPlace(sql, place)}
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
  place?: VisiblePlace,
): Promise<BreakdownRow[]> {
  const inRange = sql`project_id = ${project.id} and ts >= ${range.from} and ts < ${range.to}
                      and ${countable(sql)} ${inPlace(sql, place)}`;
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
  /** Time between a session's first and last event. Zero for a one-page session. */
  avgSessionSeconds: number | null;
  /** Share of sessions with exactly one page visit, 0 to 1. */
  singlePageRate: number | null;
  /**
   * Time on site per session. Measured from the visible time the snippet reports,
   * over the sessions that have any; when none has, the first-to-last-event time
   * of every session is used instead and `estimated` is true.
   */
  avgTimeOnSiteSeconds: number | null;
  medianTimeOnSiteSeconds: number | null;
  /** Share of sessions with measured visible time, 0 to 1. Null when there are no sessions. */
  measuredShare: number | null;
  estimated: boolean;
};

export async function getEngagement(
  sql: Sql,
  project: VisibleProject,
  range: Range,
  place?: VisiblePlace,
): Promise<Engagement> {
  const gap = sql`${`${SESSION_GAP_MINUTES} minutes`}::interval`;
  const [row] = await sql<
    (Omit<
      Engagement,
      "avgTimeOnSiteSeconds" | "medianTimeOnSiteSeconds" | "measuredShare" | "estimated"
    > & {
      measured: number;
      avgEngaged: number | null;
      medianEngaged: number | null;
      medianSessionSeconds: number | null;
    })[]
  >`
    with e as (
      -- Sessions are cut on countable events only: an engagement row never opens one.
      select visitor_id, ts, type, engaged_seconds,
             case when type = 'engagement' then 0
                  when ts - max(ts) filter (where ${countable(sql)}) over (
                         partition by visitor_id order by ts
                         rows between unbounded preceding and 1 preceding) <= ${gap}
                  then 0 else 1 end as new_session
      from events
      where project_id = ${project.id} and ts >= ${range.from} and ts < ${range.to}
        ${inPlace(sql, place)}
    ),
    s as (
      -- Each engagement row joins the session of the countable event before it.
      select visitor_id, ts, type, engaged_seconds,
             sum(new_session) over (partition by visitor_id order by ts) as session_no
      from e
    ),
    per_session as (
      select count(*) filter (where type = 'pageview') as pageviews,
             extract(epoch from max(ts) filter (where ${countable(sql)})
                              - min(ts) filter (where ${countable(sql)})) as seconds,
             sum(engaged_seconds) as engaged
      from s group by visitor_id, session_no
      -- Visible time whose page visit lies before the range belongs to no session here.
      having count(*) filter (where ${countable(sql)}) > 0
    )
    select count(*)::int as sessions,
           avg(pageviews)::float8 as "pagesPerSession",
           avg(seconds)::float8 as "avgSessionSeconds",
           (count(*) filter (where pageviews = 1))::float8 / nullif(count(*), 0) as "singlePageRate",
           (count(engaged))::int as measured,
           avg(engaged)::float8 as "avgEngaged",
           (percentile_cont(0.5) within group (order by engaged))::float8 as "medianEngaged",
           (percentile_cont(0.5) within group (order by seconds))::float8 as "medianSessionSeconds"
    from per_session`;
  const { measured, avgEngaged, medianEngaged, medianSessionSeconds, ...base } = row!;
  const estimated = base.sessions > 0 && measured === 0;
  return {
    ...base,
    avgTimeOnSiteSeconds: estimated ? base.avgSessionSeconds : avgEngaged,
    medianTimeOnSiteSeconds: estimated ? medianSessionSeconds : medianEngaged,
    measuredShare: base.sessions > 0 ? measured / base.sessions : null,
    estimated,
  };
}

export type Lifespan = {
  /** Visitors with an event in the range. */
  visitors: number;
  /** Of those, how many were seen on more than one UTC day, across all retained events. */
  returning: number;
  /** returning / visitors, 0 to 1. Null when the range has no visitors. */
  returningShare: number | null;
  /** Days between first and last visit, over returning visitors only. Null when there are none. */
  avgLifespanDays: number | null;
  medianLifespanDays: number | null;
};

const oneDecimal = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

/**
 * How long visitors keep coming back. First and last visit come from every retained
 * event, not only the range, so a visitor's history is not cut off at its edges.
 */
export async function getLifespan(
  sql: Sql,
  project: VisibleProject,
  range: Range,
): Promise<Lifespan> {
  const [row] = await sql<
    { visitors: number; returning: number; avg: number | null; median: number | null }[]
  >`
    with active as (
      select distinct visitor_id from events
      where project_id = ${project.id} and ts >= ${range.from} and ts < ${range.to}
        and ${countable(sql)}
    ), span as (
      select e.visitor_id,
             extract(epoch from max(e.ts) - min(e.ts)) / 86400 as days,
             count(distinct date_trunc('day', e.ts, 'UTC')) as days_seen
      from events e join active a using (visitor_id)
      where e.project_id = ${project.id} and ${countable(sql)}
      group by 1
    )
    select count(*)::int as visitors,
           (count(*) filter (where days_seen > 1))::int as returning,
           (avg(days) filter (where days_seen > 1))::float8 as avg,
           (percentile_cont(0.5) within group (order by days)
              filter (where days_seen > 1))::float8 as median
    from span`;
  const { visitors, returning, avg, median } = row!;
  return {
    visitors,
    returning,
    returningShare: visitors > 0 ? returning / visitors : null,
    avgLifespanDays: oneDecimal(avg),
    medianLifespanDays: oneDecimal(median),
  };
}

export const OTHER = "Other";

/** How a row of the geography report is labelled: a real place, a group of small ones, or no data. */
export type PlaceKind = "named" | "other" | "unknown";

export type GeoCity = {
  kind: PlaceKind;
  /** GeoNames ID. Null for "Other" and "Unknown". */
  id: number | null;
  name: string;
  visitors: number;
  pageviews: number;
  lat: number | null;
  lon: number | null;
};

export type GeoRegion = {
  kind: PlaceKind;
  /** ISO 3166-2 code. Null for "Other" and "Unknown". */
  code: string | null;
  name: string;
  visitors: number;
  pageviews: number;
  cities: GeoCity[];
};

export type GeoCountry = {
  kind: "named" | "unknown";
  /** ISO 3166-1 alpha-2 code. Null when the country is unknown. */
  code: string | null;
  name: string;
  visitors: number;
  pageviews: number;
  regions: GeoRegion[];
};

const countryNames = new Intl.DisplayNames(["en"], { type: "region" });

export function countryName(code: string): string {
  try {
    return countryNames.of(code) ?? code;
  } catch {
    return code;
  }
}

const knownCountries = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

/** Whether a two-letter code names a real country or territory. "ZZ" and unassigned codes do not. */
function isCountry(code: string): boolean {
  try {
    return code !== "ZZ" && knownCountries.of(code) !== undefined;
  } catch {
    return false;
  }
}

const byVisitors = <T extends { kind: string; visitors: number; pageviews: number; name: string }>(
  a: T,
  b: T,
) =>
  b.visitors - a.visitors ||
  b.pageviews - a.pageviews ||
  Number(a.kind !== "named") - Number(b.kind !== "named") ||
  a.name.localeCompare(b.name);

/**
 * Visitors and page visits by country, with regions beneath each country and cities
 * beneath each region. A region or city with fewer than `minVisitors` visitors in the
 * range is never named: its visitors are counted under "Other" for its parent. This
 * is the only place that decision is made; the table and the map both read its result.
 *
 * A visitor seen in two places counts in both, and once in whatever contains both.
 */
export async function getGeography(
  sql: Sql,
  project: VisibleProject,
  range: Range,
  minVisitors: number,
): Promise<GeoCountry[]> {
  const rows = await sql<
    {
      country: string | null;
      regionKey: string | null;
      cityKey: number | null;
      level: number;
      visitors: number;
      pageviews: number;
    }[]
  >`
    with v as (
      select country, region, city_id, visitor_id,
             count(*) filter (where type = 'pageview') as pageviews
      from events
      where project_id = ${project.id} and ts >= ${range.from} and ts < ${range.to}
        and ${countable(sql)}
      group by 1, 2, 3, 4
    ), r as (
      select country, region, count(distinct visitor_id) as n
      from v where region is not null group by 1, 2
    ), c as (
      select city_id, count(distinct visitor_id) as n
      from v where city_id is not null group by 1
    ), labelled as (
      -- '' and 0 stand for unknown, '~' and -1 for a place too small to name.
      select v.country, v.visitor_id, v.pageviews,
             case when v.region is null then ''
                  when r.n >= ${minVisitors} then v.region else '~' end as region_key,
             case when v.city_id is null then 0
                  when c.n >= ${minVisitors} and (v.region is null or r.n >= ${minVisitors})
                  then v.city_id else -1 end as city_key
      from v
      left join r on r.country = v.country and r.region = v.region
      left join c on c.city_id = v.city_id
    )
    select country, region_key as "regionKey", city_key as "cityKey",
           (grouping(region_key) + grouping(city_key))::int as level,
           count(distinct visitor_id)::int as visitors, sum(pageviews)::int as pageviews
    from labelled
    group by grouping sets ((country), (country, region_key), (country, region_key, city_key))`;

  const regionCodes = [
    ...new Set(rows.map((r) => r.regionKey).filter((k): k is string => !!k && k !== "~")),
  ];
  const cityIds = [...new Set(rows.map((r) => r.cityKey).filter((k): k is number => !!k && k > 0))];
  const regionNames = new Map(
    regionCodes.length
      ? (
          await sql<{ code: string; name: string }[]>`
            select code, name from regions where code in ${sql(regionCodes)}`
        ).map((r) => [r.code, r.name])
      : [],
  );
  const cityRows = new Map(
    cityIds.length
      ? (
          await sql<{ id: number; name: string; lat: number | null; lon: number | null }[]>`
            select id, name, lat, lon from cities where id in ${sql(cityIds)}`
        ).map((c) => [c.id, c])
      : [],
  );

  const countries = new Map<string, GeoCountry>();
  const regions = new Map<string, GeoRegion>();
  // Level 2 rows are countries, 1 regions, 0 cities; parents are built first.
  for (const row of [...rows].sort((a, b) => b.level - a.level)) {
    const counts = { visitors: row.visitors, pageviews: row.pageviews };
    const countryKey = row.country ?? "";
    if (row.level === 2) {
      countries.set(countryKey, {
        kind: row.country ? "named" : "unknown",
        code: row.country,
        name: row.country ? countryName(row.country) : UNKNOWN,
        ...counts,
        regions: [],
      });
    } else if (row.level === 1) {
      const key = row.regionKey as string;
      const region: GeoRegion =
        key === ""
          ? { kind: "unknown", code: null, name: UNKNOWN, ...counts, cities: [] }
          : key === "~"
            ? { kind: "other", code: null, name: OTHER, ...counts, cities: [] }
            : {
                kind: "named",
                code: key,
                name: regionNames.get(key) ?? key,
                ...counts,
                cities: [],
              };
      regions.set(`${countryKey}|${key}`, region);
      countries.get(countryKey)?.regions.push(region);
    } else {
      const key = row.cityKey as number;
      const known = cityRows.get(key);
      const city: GeoCity =
        key === 0
          ? { kind: "unknown", id: null, name: UNKNOWN, ...counts, lat: null, lon: null }
          : key === -1 || !known
            ? { kind: "other", id: null, name: OTHER, ...counts, lat: null, lon: null }
            : {
                kind: "named",
                id: key,
                name: known.name,
                ...counts,
                lat: known.lat,
                lon: known.lon,
              };
      regions.get(`${countryKey}|${row.regionKey}`)?.cities.push(city);
    }
  }

  const result = [...countries.values()].sort(byVisitors);
  for (const country of result) {
    for (const region of country.regions) {
      region.cities.sort(byVisitors);
      // "Unknown" alone says nothing the row above it does not.
      if (region.cities.length === 1 && region.cities[0]!.kind === "unknown") region.cities = [];
    }
    country.regions.sort(byVisitors);
    const only = country.regions.length === 1 ? country.regions[0]! : null;
    if (only && only.kind === "unknown" && only.cities.length === 0) country.regions = [];
  }
  return result;
}

/** A place as it arrives in a URL or a tool call, not yet checked. */
export type PlaceInput = { country: string; region?: string; city?: string };

export const PLACE_FORMAT =
  'a two-letter country code such as "DE", optionally with a region code such as "DE-BE" ' +
  "and a numeric city ID, both as listed by the geography report";

export type PlaceResult =
  | { ok: true; place: VisiblePlace }
  /** `invalid`: not a place we know. `too_few`: a real place with too few visitors to report on. */
  | { ok: false; reason: "invalid" | "too_few" };

/**
 * Checks a requested place before any report is narrowed to it. Countries are always
 * allowed. A region or city must exist and must have at least `minVisitors` visitors
 * in the range, the same rule the geography report uses to decide what to name.
 */
export async function resolvePlace(
  sql: Sql,
  project: VisibleProject,
  range: Range,
  input: PlaceInput,
  minVisitors: number,
): Promise<PlaceResult> {
  const invalid = { ok: false, reason: "invalid" } as const;
  const country = input.country.toUpperCase();
  if (!/^[A-Z]{2}$/.test(country) || !isCountry(country)) return invalid;

  let region: VisiblePlace["region"] = null;
  if (input.region) {
    const code = input.region.toUpperCase();
    if (!/^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(code) || !code.startsWith(`${country}-`)) return invalid;
    const [row] = await sql<{ name: string }[]>`select name from regions where code = ${code}`;
    if (!row) return invalid;
    region = { code, name: row.name };
  }

  let city: VisiblePlace["city"] = null;
  if (input.city) {
    if (!/^[0-9]{1,9}$/.test(input.city)) return invalid;
    const id = Number(input.city);
    const [row] = await sql<{ name: string }[]>`
      select name from cities
      where id = ${id} and country = ${country}
        and (${region?.code ?? null}::text is null or region = ${region?.code ?? null})`;
    if (!row) return invalid;
    city = { id, name: row.name };
  }

  const place = { country, countryName: countryName(country), region, city } as VisiblePlace;
  if (region || city) {
    const [row] = await sql<{ n: number }[]>`
      select count(distinct visitor_id)::int as n from events
      where project_id = ${project.id} and ts >= ${range.from} and ts < ${range.to}
        and ${countable(sql)} ${inPlace(sql, place)}`;
    if (row!.n < minVisitors) return { ok: false, reason: "too_few" };
  }
  return { ok: true, place };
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
      from events where project_id = ${project.id} and ${countable(sql)} group by 1
    ), active as (
      select distinct visitor_id, date_trunc('week', ts, 'UTC') as week
      from events
      where project_id = ${project.id} and ts >= ${firstCohort} and ${countable(sql)}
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
  const [row] = await sql`
    select 1 from events where project_id = ${project.id} and ${countable(sql)} limit 1`;
  return Boolean(row);
}
