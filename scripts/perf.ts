// Seeds a large project and times every dashboard report plus a full CSV export.
// Usage: npx tsx scripts/perf.ts [events=3000000]
// Uses a throwaway database (analytics_perf) on the Docker Compose Postgres.
import postgres from "postgres";
import type { Viewer } from "../src/auth/viewer.ts";
import { connect, ensureEventPartition, migrate } from "../src/db.ts";
import { exportCsv } from "../src/export.ts";
import { resolveProject } from "../src/projects.ts";
import {
  DIMENSIONS,
  getBreakdown,
  getCustomEvents,
  getEngagement,
  getGeography,
  getLifespan,
  getOverview,
  getRetention,
  getTimeseries,
  type Range,
} from "../src/reports.ts";

const ADMIN_URL =
  process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres:postgres@localhost:54329/postgres";
const total = Number(process.argv[2] ?? 3_000_000);
const DAYS = 90;
const DAY_MS = 86_400_000;

const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
await admin.unsafe("drop database if exists analytics_perf with (force)");
await admin.unsafe("create database analytics_perf");
await admin.end();
const url = new URL(ADMIN_URL);
url.pathname = "/analytics_perf";
const sql = connect(url.toString());
await migrate(sql);

const now = new Date();
for (let d = 0; d <= DAYS + 31; d += 28) {
  await ensureEventPartition(sql, new Date(now.getTime() - d * DAY_MS));
}

const [user] = await sql`insert into users (oauth_sub, email) values ('perf', 'perf@x.test')
                         returning id`;
const [big] = await sql`insert into projects (owner_id, name, write_key)
                        values (${user!.id}, 'big', 'pk_big') returning id`;
const [noise] = await sql`insert into projects (owner_id, name, write_key)
                          values (${user!.id}, 'noise', 'pk_noise') returning id`;

console.log(
  `Seeding ${total.toLocaleString()} events over ${DAYS} days (plus a third as many for another project)...`,
);
const seedStart = performance.now();
for (const [projectId, n] of [
  [big!.id, total],
  [noise!.id, Math.floor(total / 3)],
] as const) {
  // Visitors are drawn with a skew so some return often and most rarely, as on a real site.
  // Just over half are page visits, a third the time-on-page reports that follow them, the rest
  // custom events. A visitor stays in one place, as real visitors mostly do: each country has
  // five cities in five regions, one visitor in eleven has no city, and one event in fifty comes
  // from somewhere else.
  await sql`
    insert into events (project_id, ts, type, name, path, referrer_host, utm_source, country,
                        region, city_id, engaged_seconds, device, browser, os, visitor_id)
    select ${projectId},
           now() - random() * ${DAYS} * interval '1 day',
           case when r < 0.55 then 'pageview' when r < 0.9 then 'engagement' else 'custom' end,
           case when r < 0.9 then null else (array['signup','share','download'])[1 + (i % 3)] end,
           '/page/' || (power(random(), 3) * 50)::int,
           case when i % 4 = 0 and r < 0.55 then (array['news.example.org','google.com','github.com','slack.com'])[1 + (i % 7) % 4] end,
           case when i % 20 = 0 and r < 0.55 then 'newsletter' end,
           (array['US','IN','GB','DE','CA','BR','SG',null])[1 + (p % 8)],
           case when p % 8 < 7 and p % 11 <> 0
                then (array['US','IN','GB','DE','CA','BR','SG'])[1 + (p % 8)] || '-R' || ((p / 8) % 5) end,
           case when p % 8 < 7 and p % 11 <> 0 then 1 + (p % 8) * 5 + (p / 8) % 5 end,
           case when r >= 0.55 and r < 0.9 then 1 + (random() * 180)::int end,
           (array['Desktop','Mobile','Tablet'])[1 + (i % 3)],
           (array['Chrome','Safari','Firefox','Edge'])[1 + (i % 4)],
           (array['macOS','Windows','iOS','Android','Linux'])[1 + (i % 5)],
           'v' || vn
    from (select i, r, vn, case when i % 50 = 0 then vn + 3 else vn end as p
          from (select i, random() as r, (power(random(), 2) * ${Math.floor(n / 15)})::int as vn
                from generate_series(1, ${n}::int) as i) g) s`;
}
await sql`
  insert into regions (code, name)
  select c || '-R' || k, c || ' region ' || k
  from unnest(array['US','IN','GB','DE','CA','BR','SG']) as c, generate_series(0, 4) as k`;
await sql`
  insert into cities (id, name, country, region, lat, lon)
  select 1 + (ci - 1) * 5 + k, c || ' city ' || k, c, c || '-R' || k, ci * 5, k * 10
  from unnest(array['US','IN','GB','DE','CA','BR','SG']) with ordinality as t(c, ci),
       generate_series(0, 4) as k`;
// As autovacuum does on a live table: without it index-only scans still visit the heap.
await sql`vacuum analyze events`;
console.log(`Seeded in ${((performance.now() - seedStart) / 1000).toFixed(1)}s\n`);

const viewer: Viewer = {
  id: user!.id,
  sub: "perf",
  email: "",
  name: "",
  slackId: null,
  role: "user",
  isAdmin: false,
  via: "session",
};
const project = (await resolveProject(sql, viewer, big!.id))!;
const range = (days: number): Range => ({
  from: new Date(now.getTime() - days * DAY_MS),
  to: new Date(now.getTime() + DAY_MS),
});

async function time<T>(fn: () => Promise<T>): Promise<number> {
  await fn(); // warm the cache so we measure the query, not the first disk read
  const runs: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    await fn();
    runs.push(performance.now() - t);
  }
  return runs.sort((a, b) => a - b)[1]!;
}

const rows: { report: string; d7: number; d30: number; d90: number }[] = [];
const reports: [string, (r: Range) => Promise<unknown>][] = [
  ["overview", (r) => getOverview(sql, project, r)],
  ["timeseries", (r) => getTimeseries(sql, project, r)],
  ["engagement", (r) => getEngagement(sql, project, r)],
  ["retention", (r) => getRetention(sql, project, r)],
  ["custom events", (r) => getCustomEvents(sql, project, r)],
  ["geography", (r) => getGeography(sql, project, r, 5)],
  ["lifespan", (r) => getLifespan(sql, project, r)],
  ...DIMENSIONS.map(
    (d) =>
      [`breakdown: ${d}`, (r: Range) => getBreakdown(sql, project, r, d)] as [
        string,
        (r: Range) => Promise<unknown>,
      ],
  ),
];
for (const [name, fn] of reports) {
  rows.push({
    report: name,
    d7: await time(() => fn(range(7))),
    d30: await time(() => fn(range(30))),
    d90: await time(() => fn(range(90))),
  });
}
const counts = await Promise.all(
  [7, 30, 90].map(
    async (d) =>
      (
        await sql`
    select count(*)::int as n from events
    where project_id = ${project.id} and ts >= ${range(d).from} and ts < ${range(d).to}`
      )[0]!.n as number,
  ),
);
console.log(
  `Events in range: 7d ${counts[0]!.toLocaleString()}, 30d ${counts[1]!.toLocaleString()}, 90d ${counts[2]!.toLocaleString()}`,
);
console.log("\n| Report | 7 days | 30 days | 90 days |\n|---|---|---|---|");
for (const r of rows) {
  console.log(
    `| ${r.report} | ${r.d7.toFixed(0)} ms | ${r.d30.toFixed(0)} ms | ${r.d90.toFixed(0)} ms |`,
  );
}

const plan = await sql`
  explain select count(distinct visitor_id) from events
  where project_id = ${project.id} and ts >= ${range(7).from} and ts < ${range(7).to}`;
const planText = plan.map((r) => r["QUERY PLAN"]).join("\n");
console.log(
  `\nIndex used for a 7-day range scan: ${/Index (Only )?Scan|Bitmap Index Scan/.test(planText)}`,
);
console.log(
  planText
    .split("\n")
    .filter((l) => /Scan/.test(l))
    .slice(0, 4)
    .join("\n"),
);

// Full export: memory should stay flat however many rows are streamed.
globalThis.gc?.();
const before = process.memoryUsage().rss;
let peak = before;
let bytes = 0;
let lines = 0;
const exportStart = performance.now();
const reader = exportCsv(sql, project, range(DAYS + 1)).getReader();
for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  bytes += value.byteLength;
  for (const b of value) if (b === 10) lines++;
  peak = Math.max(peak, process.memoryUsage().rss);
}
const mb = (n: number) => `${(n / 1048576).toFixed(0)} MB`;
console.log(
  `\nExport: ${(lines - 1).toLocaleString()} rows, ${mb(bytes)} in ${((performance.now() - exportStart) / 1000).toFixed(1)}s. ` +
    `Process memory before ${mb(before)}, peak ${mb(peak)} (grew ${mb(peak - before)}).`,
);

await sql.end();
