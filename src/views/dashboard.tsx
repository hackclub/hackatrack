import type { FC } from "hono/jsx";
import type { Viewer } from "../auth/viewer.ts";
import type { Project } from "../projects.ts";
import {
  type BreakdownRow,
  type Cohort,
  type CustomEventRow,
  type DayPoint,
  type Dimension,
  type Engagement,
  isoDay,
  type Overview,
  type Range,
  RETENTION_WEEKS,
} from "../reports.ts";
import { Icon, type IconName, Layout } from "./layout.tsx";
import { PageHero, SetupInstructions } from "./pages.tsx";

export type DashboardData = {
  overview: Overview;
  timeseries: DayPoint[];
  breakdowns: Record<Dimension, BreakdownRow[]>;
  customEvents: CustomEventRow[];
  retention: Cohort[];
  engagement: Engagement;
};

const DAY_MS = 86_400_000;
const num = (n: number) => n.toLocaleString("en-US");
const pct = (share: number) => `${Math.round(share * 100)}%`;

function duration(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** Rounds up to 1, 2 or 5 times a power of ten so axis labels are round numbers. */
function niceMax(value: number): number {
  if (value <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 4, 5, 10]) if (value <= step * pow) return step * pow;
  return 10 * pow;
}

const TimeChart: FC<{ points: DayPoint[] }> = ({ points }) => {
  const W = 720;
  const H = 220;
  const pad = { left: 44, right: 12, top: 10, bottom: 24 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const max = niceMax(Math.max(...points.map((p) => Math.max(p.visitors, p.pageviews)), 0));
  const n = points.length;
  const x = (i: number) => pad.left + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v: number) => pad.top + plotH - (v / max) * plotH;
  const line = (key: "visitors" | "pageviews") =>
    points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join("");
  const ticks = [0, max / 2, max];
  const labelAt = n <= 2 ? points.map((_, i) => i) : [0, Math.floor((n - 1) / 2), n - 1];
  const band = n === 1 ? plotW : plotW / (n - 1);
  const dots = n <= 14;

  return (
    <svg
      class="chart"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label="Visitors and page visits per day"
    >
      {ticks.map((t) => (
        <>
          <line class="grid" x1={pad.left} x2={W - pad.right} y1={y(t)} y2={y(t)} />
          <text x={pad.left - 8} y={y(t) + 4} text-anchor="end">
            {num(t)}
          </text>
        </>
      ))}
      {labelAt.map((i) => (
        <text
          x={x(i)}
          y={H - 6}
          text-anchor={i === 0 && n > 1 ? "start" : i === n - 1 && n > 1 ? "end" : "middle"}
        >
          {points[i]!.day}
        </text>
      ))}
      <path class="s2" d={line("pageviews")} />
      <path class="s1" d={line("visitors")} />
      {dots &&
        points.map((p, i) => (
          <>
            <circle class="d2" cx={x(i)} cy={y(p.pageviews)} r="4" />
            <circle class="d1" cx={x(i)} cy={y(p.visitors)} r="4" />
          </>
        ))}
      {points.map((p, i) => (
        <rect class="hit" x={x(i) - band / 2} y={pad.top} width={band} height={plotH}>
          <title>{`${p.day}: ${num(p.visitors)} visitors, ${num(p.pageviews)} page visits`}</title>
        </rect>
      ))}
    </svg>
  );
};

const BreakdownTable: FC<{ title: string; label: string; tint: string; rows: BreakdownRow[] }> = ({
  title,
  label,
  tint,
  rows,
}) => {
  const top = Math.max(...rows.map((r) => r.visitors), 1);
  return (
    <div class={`panel t-${tint}`}>
      <h2>{title}</h2>
      {rows.length === 0 ? (
        <p class="muted">Nothing in this range.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{label}</th>
              <th class="num">Visitors</th>
              <th class="num">Page visits</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr>
                <td class="label" title={r.value}>
                  <div class="bar" style={`width:${((r.visitors / top) * 100).toFixed(1)}%`} />
                  <span>{r.value}</span>
                </td>
                <td class="num">{num(r.visitors)}</td>
                <td class="num">{num(r.pageviews)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};

const RetentionTable: FC<{ cohorts: Cohort[] }> = ({ cohorts }) => (
  <div class="panel">
    <h2>Retention by week first seen</h2>
    {cohorts.length === 0 ? (
      <p class="muted">No new visitors in this range.</p>
    ) : (
      <div class="scroll">
        <table class="cohort">
          <thead>
            <tr>
              <th>Week of</th>
              <th>New visitors</th>
              {Array.from({ length: RETENTION_WEEKS }, (_, i) => (
                <th>Week {i + 1}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cohorts.map((c) => (
              <tr>
                <td>{c.week}</td>
                <td>{num(c.size)}</td>
                {c.returned.map((share) =>
                  share === null ? (
                    <td class="muted" title="This week has not happened yet">
                      –
                    </td>
                  ) : (
                    <td>
                      <span
                        style={`background:color-mix(in srgb, var(--blue) ${Math.round(share * 60)}%, transparent)`}
                      >
                        {pct(share)}
                      </span>
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
    <p class="muted">
      Share of each week's new visitors who came back in a later week. A dash means that week has
      not happened yet.
    </p>
  </div>
);

const Stat: FC<{ icon: IconName; color: string; value: string; label: string }> = ({
  icon,
  color,
  value,
  label,
}) => (
  <div class="stat">
    <span class={`disc c-${color}`}>
      <Icon name={icon} />
    </span>
    <b>{value}</b>
    <span>{label}</span>
  </div>
);

/**
 * Everything computed from events. It takes no viewer, so an owner and an admin
 * looking at the same project and range get byte-identical markup.
 */
export const Reports: FC<{ data: DashboardData }> = ({ data }) => {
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
        <Stat
          icon="clock"
          color="purple"
          value={
            engagement.avgSessionSeconds === null ? "–" : duration(engagement.avgSessionSeconds)
          }
          label="Average session length"
        />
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
        <details>
          <summary class="muted">Show as table</summary>
          <div class="scroll">
            <table>
              <thead>
                <tr>
                  <th>Day</th>
                  <th class="num">Visitors</th>
                  <th class="num">Page visits</th>
                </tr>
              </thead>
              <tbody>
                {data.timeseries.map((p) => (
                  <tr>
                    <td>{p.day}</td>
                    <td class="num">{num(p.visitors)}</td>
                    <td class="num">{num(p.pageviews)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>

      <div class="grid">
        <BreakdownTable title="Top pages" tint="blue" label="Page" rows={breakdowns.page} />
        <BreakdownTable
          title="Where visitors came from"
          tint="red"
          label="Referrer"
          rows={breakdowns.referrer}
        />
        <BreakdownTable title="Countries" tint="green" label="Country" rows={breakdowns.country} />
        <BreakdownTable
          title="Campaign sources"
          tint="orange"
          label="UTM source"
          rows={breakdowns.utm_source}
        />
        <BreakdownTable title="Devices" tint="purple" label="Device" rows={breakdowns.device} />
        <BreakdownTable title="Browsers" tint="cyan" label="Browser" rows={breakdowns.browser} />
        <BreakdownTable title="Operating systems" tint="yellow" label="OS" rows={breakdowns.os} />
        <div class="panel">
          <h2>Custom events</h2>
          {data.customEvents.length === 0 ? (
            <p class="muted">No custom events in this range.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Event</th>
                  <th class="num">Times</th>
                  <th class="num">Visitors</th>
                </tr>
              </thead>
              <tbody>
                {data.customEvents.map((e) => (
                  <tr>
                    <td>{e.name}</td>
                    <td class="num">{num(e.occurrences)}</td>
                    <td class="num">{num(e.visitors)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <RetentionTable cohorts={data.retention} />
    </section>
  );
};

const PRESETS = [
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
  { label: "12 months", days: 365 },
];

export const DashboardPage: FC<{
  viewer: Viewer;
  baseUrl: string;
  project: Project;
  range: Range;
  now: Date;
  data: DashboardData | null;
  error?: string;
}> = ({ viewer, baseUrl, project, range, now, data, error }) => {
  const from = isoDay(range.from);
  const to = isoDay(new Date(range.to.getTime() - DAY_MS));
  const today = isoDay(now);
  const isOwner = project.ownerId === viewer.id;
  const base = `/projects/${project.id}`;
  return (
    <Layout title={project.name} viewer={viewer} nav={isOwner ? "projects" : "shared"}>
      <PageHero title={project.name}>
        <div class="row">
          <span class={project.shared ? "tag shared" : "tag"}>
            {project.shared ? "Shared with Hack Club" : "Private"}
          </span>
          {!isOwner && (
            <span class="muted">Owned by {project.ownerName || project.ownerEmail}</span>
          )}
        </div>
        {isOwner && (
          <div class="row">
            <a class="button quiet" href={`${base}/setup`}>
              <Icon name="code" />
              Setup
            </a>
            <a class="button quiet" href={`${base}/settings`}>
              <Icon name="sliders" />
              Settings
            </a>
          </div>
        )}
      </PageHero>

      {data === null && !error ? (
        <div class="panel">
          <h2>Waiting for the first event</h2>
          <p class="muted">Nothing has been recorded yet. Add the snippet and load a page.</p>
          <SetupInstructions baseUrl={baseUrl} project={project} />
        </div>
      ) : (
        <>
          <form method="get" action={base} class="panel row">
            {PRESETS.map((p) => {
              const start = isoDay(new Date(now.getTime() - (p.days - 1) * DAY_MS));
              const active = start === from && to === today;
              return (
                <a
                  class={active ? "button quiet on" : "button quiet"}
                  href={`${base}?from=${start}&to=${today}`}
                >
                  {p.label}
                </a>
              );
            })}
            <input type="date" name="from" value={from} aria-label="From" />
            <input type="date" name="to" value={to} aria-label="To" />
            <button type="submit" class="quiet">
              Apply
            </button>
            <a class="button quiet" href={`${base}/export.csv?from=${from}&to=${to}`}>
              <Icon name="download" />
              Export CSV
            </a>
          </form>
          {error && <p class="error">{error}</p>}
          {data && <Reports data={data} />}
        </>
      )}
    </Layout>
  );
};
