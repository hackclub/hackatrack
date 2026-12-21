import type { FC } from "hono/jsx";
import type { Viewer } from "../auth/viewer.ts";
import type { Project } from "../projects.ts";
import type {
  BreakdownRow,
  DayPoint,
  Engagement,
  Overview,
  Range,
  VisiblePlace,
} from "../reports.ts";
import {
  BreakdownTable,
  num,
  pct,
  RangeBar,
  rangeDays,
  Stat,
  TimeChart,
  TimeOnSiteStat,
} from "./dashboard.tsx";
import { placePath } from "./geography.tsx";
import { Layout } from "./layout.tsx";
import { PageHero } from "./pages.tsx";

export const PLACE_DIMENSIONS = ["page", "referrer", "device", "browser", "os"] as const;
export type PlaceDimension = (typeof PLACE_DIMENSIONS)[number];

export type PlaceData = {
  overview: Overview;
  timeseries: DayPoint[];
  breakdowns: Record<PlaceDimension, BreakdownRow[]>;
  engagement: Engagement;
};

/** "Berlin, Germany", "California, United States", "Germany". */
export function placeTitle(place: VisiblePlace): string {
  const parts = [place.city?.name, place.region?.name, place.countryName].filter(Boolean);
  // A city-state's region repeats the city's name.
  return [...new Set(parts)].join(", ");
}

/** The reports for one place. Like the dashboard's, it takes no viewer. */
export const PlaceReports: FC<{ data: PlaceData }> = ({ data }) => {
  const { overview, engagement, breakdowns } = data;
  return (
    <section id="reports">
      <div class="panel stats">
        <Stat icon="person" color="blue" value={num(overview.visitors)} label="Visitors" />
        <Stat icon="eye" color="orange" value={num(overview.pageviews)} label="Page visits" />
        <Stat icon="layers" color="yellow" value={num(overview.sessions)} label="Sessions" />
        <Stat
          icon="chart"
          color="green"
          value={engagement.pagesPerSession === null ? "–" : engagement.pagesPerSession.toFixed(1)}
          label="Page visits per session"
        />
        <TimeOnSiteStat engagement={engagement} />
        <Stat
          icon="bounce"
          color="red"
          value={engagement.singlePageRate === null ? "–" : pct(engagement.singlePageRate)}
          label="Single-page sessions"
        />
      </div>
      <div class="panel">
        <div class="head">
          <h2>Visitors and page visits per day (UTC)</h2>
          <div class="legend">
            <span>
              <i class="k1" />
              Visitors
            </span>
            <span>
              <i class="k2" />
              Page visits
            </span>
          </div>
        </div>
        <TimeChart points={data.timeseries} />
      </div>
      <div class="grid">
        <BreakdownTable title="Top pages" tint="blue" label="Page" rows={breakdowns.page} />
        <BreakdownTable
          title="Where visitors came from"
          tint="red"
          label="Referrer"
          rows={breakdowns.referrer}
        />
        <BreakdownTable title="Devices" tint="purple" label="Device" rows={breakdowns.device} />
        <BreakdownTable title="Browsers" tint="cyan" label="Browser" rows={breakdowns.browser} />
        <BreakdownTable title="Operating systems" tint="yellow" label="OS" rows={breakdowns.os} />
      </div>
    </section>
  );
};

export const PlacePage: FC<{
  viewer: Viewer;
  project: Project;
  /** Null when the place has too few visitors in the range to be reported on. */
  place: VisiblePlace | null;
  /** The place as requested, for the links that keep the viewer on it. */
  path: string;
  range: Range;
  now: Date;
  data: PlaceData | null;
  minVisitors: number;
  error?: string;
}> = ({ viewer, project, place, path, range, now, data, minVisitors, error }) => {
  const { from, to } = rangeDays(range);
  const base = `/projects/${project.id}`;
  const query = `?from=${from}&to=${to}`;
  const isOwner = project.ownerId === viewer.id;
  const title = place ? placeTitle(place) : "Not enough visitors";
  return (
    <Layout
      title={`${title} · ${project.name}`}
      viewer={viewer}
      nav={isOwner ? "projects" : "shared"}
    >
      <PageHero title={title}>
        <div class="crumbs">
          <a href={`${base}${query}`}>{project.name}</a>
          {place && (place.region || place.city) && (
            <>
              {" / "}
              <a href={`${base}/places/${placePath(place.country)}${query}`}>{place.countryName}</a>
            </>
          )}
          {place?.region && place.city && (
            <>
              {" / "}
              <a href={`${base}/places/${placePath(place.country, place.region.code)}${query}`}>
                {place.region.name}
              </a>
            </>
          )}
        </div>
      </PageHero>
      <RangeBar base={`${base}/places/${path}`} range={range} now={now} />
      {error && <p class="error">{error}</p>}
      {!place && !error && (
        <div class="empty">
          <b>Not enough visitors to report on this place</b>
          Regions and cities are only reported on with at least {minVisitors} visitors in the
          selected range, so that a small place cannot point at the people in it. Try a longer
          range, or go back to <a href={`${base}${query}`}>{project.name}</a>.
        </div>
      )}
      {data && <PlaceReports data={data} />}
    </Layout>
  );
};
