import type { FC } from "hono/jsx";
import type { Viewer } from "../auth/viewer.ts";
import type { Project } from "../projects.ts";
import type { Reports as DashboardReports } from "../report-loader.ts";
import {
  type BreakdownRow,
  type Cohort,
  type DayPoint,
  type Engagement,
  isoDay,
  type Lifespan,
  type Range,
  RETENTION_WEEKS,
} from "../reports.ts";
import { formatMoney, type ReportedSales, type Revenue, type VerifiedRevenue } from "../revenue.ts";
import { GeographyPanel } from "./geography.tsx";
import { Icon, type IconName, Layout } from "./layout.tsx";
import { PageHero, SetupInstructions } from "./pages.tsx";

/** What the dashboard renders: every report section. */
export type DashboardData = DashboardReports;

const DAY_MS = 86_400_000;
export const num = (n: number) => n.toLocaleString("en-US");
export const pct = (share: number) => `${Math.round(share * 100)}%`;
const days = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "day" : "days"}`;

export function duration(seconds: number): string {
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

export const TimeChart: FC<{ points: DayPoint[] }> = ({ points }) => {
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

export const BreakdownTable: FC<{
  title: string;
  label: string;
  tint: string;
  rows: BreakdownRow[];
}> = ({ title, label, tint, rows }) => {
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

export const Stat: FC<{
  icon: IconName;
  color: string;
  value: string;
  label: string;
  note?: string;
}> = ({ icon, color, value, label, note }) => (
  <div class="stat">
    <span class={`disc c-${color}`}>
      <Icon name={icon} />
    </span>
    <b>{value}</b>
    <span>{label}</span>
    {note && <small>{note}</small>}
  </div>
);

/** Says how far the time-on-site figure can be trusted, or nothing when it is fully measured. */
export function timeOnSiteNote(e: Engagement): string | undefined {
  if (e.estimated) return "estimate";
  if (e.measuredShare !== null && e.measuredShare < 1) {
    return `${pct(e.measuredShare)} of sessions measured`;
  }
  return undefined;
}

export const TimeOnSiteStat: FC<{ engagement: Engagement }> = ({ engagement }) => (
  <Stat
    icon="clock"
    color="purple"
    value={
      engagement.avgTimeOnSiteSeconds === null ? "–" : duration(engagement.avgTimeOnSiteSeconds)
    }
    label="Time on site"
    note={timeOnSiteNote(engagement)}
  />
);

const Figure: FC<{ value: string; label: string }> = ({ value, label }) => (
  <div class="stat">
    <b>{value}</b>
    <span>{label}</span>
  </div>
);

/** How long visitors stay in a visit, and how long they keep coming back. */
const TimePanel: FC<{ engagement: Engagement; lifespan: Lifespan }> = ({
  engagement,
  lifespan,
}) => {
  const e = engagement;
  const time = (s: number | null) => (s === null ? "–" : duration(s));
  return (
    <div class="panel" id="time">
      <h2>Time on site and return visits</h2>
      <div class="stats">
        <Figure value={time(e.avgTimeOnSiteSeconds)} label="Average time on site" />
        <Figure value={time(e.medianTimeOnSiteSeconds)} label="Median time on site" />
        <Figure
          value={lifespan.returningShare === null ? "–" : pct(lifespan.returningShare)}
          label="Visitors who came back on another day"
        />
        <Figure
          value={lifespan.avgLifespanDays === null ? "–" : days(lifespan.avgLifespanDays)}
          label="Average from first to last visit"
        />
        <Figure
          value={lifespan.medianLifespanDays === null ? "–" : days(lifespan.medianLifespanDays)}
          label="Median from first to last visit"
        />
      </div>
      <p class="muted small">
        {e.estimated
          ? "Time on site is an estimate here: no session in this range reported how long its pages were on screen, so it is the time between each session's first and last event, which counts a one-page session as zero. "
          : e.measuredShare !== null && e.measuredShare < 1
            ? `Time on site is how long pages were actually on screen, per session. It is known for ${pct(e.measuredShare)} of sessions in this range; the rest are left out of the average. `
            : "Time on site is how long pages were actually on screen, per session. Time in a background tab is not counted. "}
        First to last visit is measured over visitors who came back, using everything kept for this
        project. Recent visitors have had less time to return, so it runs low for recent ranges. A
        visitor who clears their browser storage is counted as new, and Safari does that by itself
        after about a week.
      </p>
    </div>
  );
};

/**
 * Everything computed from events. It takes no viewer, so an owner and an admin
 * looking at the same project and range get byte-identical markup.
 */
/**
 * Sales the project sent about itself. Shown only when the range has any, always with
 * the label saying nobody has checked them. Currencies are listed apart, never summed.
 */
const ReportedSalesPanel: FC<{ sales: ReportedSales }> = ({ sales }) => {
  if (sales.totals.length === 0) return null;
  return (
    <div class="panel" id="reported-sales">
      <div class="head">
        <h2>Reported sales</h2>
        <span class="tag">Self-reported, not verified</span>
      </div>
      <div class="stats">
        {sales.totals.map((t) => (
          <Figure
            value={formatMoney(t.total, t.currency)}
            label={`${t.currency}, from ${num(t.sales)} ${t.sales === 1 ? "sale" : "sales"}`}
          />
        ))}
      </div>
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th>Day (UTC)</th>
              <th>Currency</th>
              <th class="num">Sales</th>
              <th class="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {sales.days.map((d) => (
              <tr>
                <td>{d.day}</td>
                <td>{d.currency}</td>
                <td class="num">{num(d.sales)}</td>
                <td class="num">{formatMoney(d.total, d.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p class="muted small">
        These are sales this project reported about itself. Hack a Track has not checked them:
        anyone who has the project's write key, which is public, can send one. Amounts in different
        currencies are not added together.
      </p>
    </div>
  );
};

const usd = (cents: number) => formatMoney(cents, "USD");

/**
 * Revenue Hack a Track read from Stripe itself. Shown only for a connected project.
 * It takes no viewer: an owner and an admin see the same figures.
 */
const VerifiedRevenuePanel: FC<{ revenue: VerifiedRevenue }> = ({ revenue }) => {
  if (!revenue.connected) return null;
  const converted = revenue.payments - revenue.unconverted;
  return (
    <div class="panel" id="verified-revenue">
      <div class="head">
        <h2>Revenue</h2>
        <span class="tag shared">Verified by Stripe</span>
      </div>
      <div class="stats">
        <Figure value={usd(revenue.netUsd)} label="Net revenue" />
        <Figure value={usd(revenue.grossUsd)} label="Gross" />
        <Figure value={usd(revenue.refundedUsd)} label="Refunded" />
        {revenue.disputedUsd > 0 && <Figure value={usd(revenue.disputedUsd)} label="Disputed" />}
        <Figure value={num(converted)} label={converted === 1 ? "Payment" : "Payments"} />
      </div>
      {revenue.days.length > 0 && (
        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>Day (UTC)</th>
                <th class="num">Payments</th>
                <th class="num">Net revenue</th>
              </tr>
            </thead>
            <tbody>
              {revenue.days.map((d) => (
                <tr>
                  <td>{d.day}</td>
                  <td class="num">{num(d.payments)}</td>
                  <td class="num">{usd(d.netUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p class="muted small">
        Read from this project's Stripe account by Hack a Track, in US dollars at the exchange rate
        on the day of each payment. Net is what was paid, minus refunds and disputes.{" "}
        {revenue.lastSyncedAt
          ? `Last refreshed ${revenue.lastSyncedAt.slice(0, 16).replace("T", " ")} UTC.`
          : "The first import is still running."}
        {revenue.unconverted > 0 &&
          ` ${num(revenue.unconverted)} ${revenue.unconverted === 1 ? "payment is" : "payments are"} in a currency that could not be converted and ${revenue.unconverted === 1 ? "is" : "are"} not included.`}
      </p>
    </div>
  );
};

export const Reports: FC<{
  data: DashboardData;
  minVisitors: number;
  /** Turns a place path such as "DE/DE-BE" into the link to its overview. */
  placeHref: (path: string) => string;
}> = ({ data, minVisitors, placeHref }) => {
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

      <GeographyPanel countries={data.geography} minVisitors={minVisitors} href={placeHref} />

      <div class="grid">
        <BreakdownTable title="Top pages" tint="blue" label="Page" rows={breakdowns.page} />
        <BreakdownTable
          title="Where visitors came from"
          tint="red"
          label="Referrer"
          rows={breakdowns.referrer}
        />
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

      <TimePanel engagement={engagement} lifespan={data.lifespan} />

      <VerifiedRevenuePanel revenue={data.revenue.verified} />

      <ReportedSalesPanel sales={data.revenue.reported} />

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

/** The inclusive first and last day of a range, as they appear in links. */
export function rangeDays(range: Range) {
  return { from: isoDay(range.from), to: isoDay(new Date(range.to.getTime() - DAY_MS)) };
}

/** Preset and custom date ranges for the page at `base`. */
export const RangeBar: FC<{ base: string; range: Range; now: Date; exportHref?: string }> = ({
  base,
  range,
  now,
  exportHref,
}) => {
  const { from, to } = rangeDays(range);
  const today = isoDay(now);
  return (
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
      {exportHref && (
        <a class="button quiet" href={exportHref}>
          <Icon name="download" />
          Export CSV
        </a>
      )}
    </form>
  );
};

export const DashboardPage: FC<{
  viewer: Viewer;
  baseUrl: string;
  project: Project;
  range: Range;
  now: Date;
  data: DashboardData | null;
  minVisitors: number;
  /** Whether verified revenue is configured on this instance. */
  stripeEnabled?: boolean;
  /** Revenue for a project with no events yet, where `data` is null. */
  revenue?: Revenue;
  error?: string;
}> = ({
  viewer,
  baseUrl,
  project,
  range,
  now,
  data,
  minVisitors,
  stripeEnabled,
  revenue,
  error,
}) => {
  const { from, to } = rangeDays(range);
  const isOwner = project.ownerId === viewer.id;
  const base = `/projects/${project.id}`;
  // Revenue does not depend on tracking: it shows even before the first event.
  const earned = data?.revenue ?? revenue;
  const hasRevenue = !!earned && (earned.verified.connected || earned.reported.totals.length > 0);
  const invite = earned && stripeEnabled && !earned.verified.connected && (
    <div class="panel" id="connect-stripe">
      <h2>Revenue</h2>
      {isOwner ? (
        <>
          <p class="muted">
            Connect your Stripe account with a read-only key to show what this project earns,
            verified by Stripe.
          </p>
          <p>
            <a class="button quiet" href={`${base}/settings#stripe`}>
              Connect Stripe
              <Icon name="arrow" />
            </a>
          </p>
        </>
      ) : (
        <p class="muted">
          No verified revenue is available: the owner has not connected a Stripe account.
        </p>
      )}
    </div>
  );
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
        <>
          <div class="panel">
            <h2>Waiting for the first event</h2>
            <p class="muted">Nothing has been recorded yet. Add the snippet and load a page.</p>
            <SetupInstructions baseUrl={baseUrl} project={project} />
          </div>
          {earned && hasRevenue && (
            <>
              <RangeBar base={base} range={range} now={now} />
              <section id="reports">
                <VerifiedRevenuePanel revenue={earned.verified} />
                <ReportedSalesPanel sales={earned.reported} />
              </section>
            </>
          )}
          {invite}
        </>
      ) : (
        <>
          <RangeBar
            base={base}
            range={range}
            now={now}
            exportHref={`${base}/export.csv?from=${from}&to=${to}`}
          />
          {error && <p class="error">{error}</p>}
          {data && (
            <Reports
              data={data}
              minVisitors={minVisitors}
              placeHref={(path) => `${base}/places/${path}?from=${from}&to=${to}`}
            />
          )}
          {invite}
        </>
      )}
    </Layout>
  );
};
