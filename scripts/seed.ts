// Fills the local development database with made-up traffic so the dashboard and the
// leaderboard can be seen with data in them. Never run it against a real deployment.
//
//   npm run seed            seed (replaces anything seeded before)
//   npm run seed -- --clear remove everything this script added
//
// What it adds:
//  - 90 days of events to every existing project that belongs to a real account
//  - made-up members (oauth_sub "seed!N"), each with one project, to fill the leaderboard
// Seeded events carry visitor ids that start with "seed-", which is how --clear finds them.
import { connect, ensureEventPartition, migrate } from "../src/db.ts";

const DAYS = 90;
const DAY_MS = 86_400_000;
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
if (!["localhost", "127.0.0.1"].includes(new URL(url).hostname)) {
  throw new Error("Refusing to seed: DATABASE_URL does not point at localhost");
}

// Seeded generator, so every run draws the same traffic.
let state = 20261211;
function rand(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (lo: number, hi: number) => lo + rand() * (hi - lo);
function pick<T>(options: readonly (readonly [T, number])[]): T {
  let total = 0;
  for (const [, w] of options) total += w;
  let r = rand() * total;
  for (const [value, w] of options) {
    r -= w;
    if (r <= 0) return value;
  }
  return options[options.length - 1]![0];
}

// [country, timezone, UTC offset in hours, weight]
const PLACES = [
  ["US", "America/New_York", -5, 16],
  ["US", "America/Chicago", -6, 8],
  ["US", "America/Los_Angeles", -8, 12],
  ["IN", "Asia/Kolkata", 5.5, 14],
  ["GB", "Europe/London", 0, 7],
  ["CA", "America/Toronto", -5, 7],
  ["DE", "Europe/Berlin", 1, 5],
  ["BR", "America/Sao_Paulo", -3, 4],
  ["SG", "Asia/Singapore", 8, 4],
  ["AU", "Australia/Sydney", 11, 4],
  ["NG", "Africa/Lagos", 1, 3],
  ["PH", "Asia/Manila", 8, 3],
  ["FR", "Europe/Paris", 1, 3],
  ["NL", "Europe/Amsterdam", 1, 2],
  ["JP", "Asia/Tokyo", 9, 2],
  ["MX", "America/Mexico_City", -6, 2],
  ["KE", "Africa/Nairobi", 3, 1],
  ["PL", "Europe/Warsaw", 1, 1],
] as const;
// [device, browser, os, weight]
const SETUPS = [
  ["Desktop", "Chrome", "macOS", 20],
  ["Desktop", "Chrome", "Windows", 22],
  ["Desktop", "Firefox", "Linux", 6],
  ["Desktop", "Firefox", "Windows", 4],
  ["Desktop", "Safari", "macOS", 9],
  ["Desktop", "Edge", "Windows", 5],
  ["Desktop", "Chrome", "Linux", 4],
  ["Mobile", "Safari", "iOS", 16],
  ["Mobile", "Chrome", "Android", 11],
  ["Mobile", "Firefox", "Android", 1],
  ["Tablet", "Safari", "iOS", 2],
] as const;
// [referrer host, utm source, utm medium, utm campaign, weight]. All null is direct traffic.
const SOURCES = [
  [null, null, null, null, 38],
  ["hackclub.slack.com", null, null, null, 17],
  ["github.com", null, null, null, 12],
  ["google.com", null, null, null, 11],
  ["hackclub.com", null, null, null, 7],
  ["news.ycombinator.com", null, null, null, 3],
  ["reddit.com", null, null, null, 3],
  ["youtube.com", null, null, null, 2],
  ["duckduckgo.com", null, null, null, 2],
  [null, "newsletter", "email", "december-update", 3],
  ["t.co", "twitter", "social", "launch", 2],
] as const;
const ENTRY_PAGES = [
  ["/", 52],
  ["/blog/how-we-built-it", 11],
  ["/docs/getting-started", 9],
  ["/gallery", 8],
  ["/blog/launch-week", 6],
  ["/docs", 5],
  ["/submit", 4],
  ["/about", 3],
  ["/faq", 2],
] as const;
const NEXT_PAGES = [
  ["/gallery", 18],
  ["/docs/getting-started", 14],
  ["/docs", 12],
  ["/", 11],
  ["/submit", 10],
  ["/about", 8],
  ["/faq", 8],
  ["/blog", 7],
  ["/blog/how-we-built-it", 5],
  ["/docs/api", 4],
  ["/blog/launch-week", 3],
] as const;
// Share of a day's visits that start in each local hour: quiet at night, busiest after school.
const HOURS = [1, 1, 1, 1, 1, 1, 2, 3, 4, 5, 5, 6, 6, 6, 7, 9, 11, 12, 12, 11, 9, 7, 4, 2].map(
  (w, h) => [h, w] as const,
);

type Shape = {
  /** New visitors on an ordinary weekday at the end of the period. */
  perDay: number;
  /** Chance a visit is a single page. */
  bounce: number;
  /** Chance a visitor ever comes back. */
  loyal: number;
  /** Days ago of a one-day burst of traffic, such as a launch. */
  spike: number;
};
type Row = Record<string, string | Date | null>;

function generate(projectId: string, tag: string, shape: Shape, now: number): Row[] {
  const rows: Row[] = [];
  const start = now - DAYS * DAY_MS;
  let serial = 0;

  function visit(visitor: Row, place: (typeof PLACES)[number], day: number, signedUp: boolean) {
    const localHour = pick(HOURS) + rand();
    const utcHour = (((localHour - place[2]) % 24) + 24) % 24;
    let ts = start + day * DAY_MS + utcHour * 3_600_000;
    if (ts >= now) return signedUp;
    const source = pick(SOURCES.map((s) => [s, s[4]] as const));
    const pages = rand() < shape.bounce ? 1 : 2 + Math.floor(-Math.log(1 - rand()) * 2.2);
    for (let p = 0; p < pages && ts < now; p++) {
      const path = p === 0 ? pick(ENTRY_PAGES) : pick(NEXT_PAGES);
      rows.push({
        ...visitor,
        ts: new Date(ts),
        type: "pageview",
        name: null,
        path,
        referrer_host: p === 0 ? source[0] : null,
        utm_source: p === 0 ? source[1] : null,
        utm_medium: p === 0 ? source[2] : null,
        utm_campaign: p === 0 ? source[3] : null,
        props: null,
      });
      const custom = (name: string, props: Record<string, string> | null) =>
        rows.push({
          ...visitor,
          ts: new Date(Math.min(ts + between(2, 20) * 1000, now - 1)),
          type: "custom",
          name,
          path,
          referrer_host: null,
          utm_source: null,
          utm_medium: null,
          utm_campaign: null,
          props: props && JSON.stringify(props),
        });
      if (path === "/submit" && !signedUp && rand() < 0.35) {
        signedUp = true;
        custom("signup", { plan: rand() < 0.8 ? "free" : "team" });
      } else if (path === "/gallery" && rand() < 0.3) {
        custom("project_opened", null);
      } else if (path.startsWith("/docs") && rand() < 0.12) {
        custom("copy_snippet", { language: rand() < 0.6 ? "html" : "js" });
      } else if (p > 0 && rand() < 0.04) {
        custom("share", { to: rand() < 0.5 ? "slack" : "link" });
      }
      ts += between(8, 170) * 1000;
    }
    return signedUp;
  }

  for (let day = 0; day <= DAYS; day++) {
    const weekday = new Date(start + day * DAY_MS).getUTCDay();
    const growth = 0.45 + 0.55 * (day / DAYS);
    const weekly = weekday === 0 || weekday === 6 ? 0.72 : 1;
    const burst = DAYS - day === shape.spike ? 3.4 : DAYS - day === shape.spike - 1 ? 1.9 : 1;
    const expected = shape.perDay * growth * weekly * burst * between(0.82, 1.18);
    const count = Math.floor(expected) + (rand() < expected % 1 ? 1 : 0);
    for (let v = 0; v < count; v++) {
      const place = pick(PLACES.map((p) => [p, p[3]] as const));
      const setup = pick(SETUPS.map((s) => [s, s[3]] as const));
      const visitor: Row = {
        project_id: projectId,
        visitor_id: `seed-${tag}-${(serial++).toString(36)}`,
        country: place[0],
        timezone: place[1],
        device: setup[0],
        browser: setup[1],
        os: setup[2],
      };
      let signedUp = visit(visitor, place, day, false);
      if (rand() > shape.loyal) continue;
      // Each return is a little less likely than the last, and gaps grow.
      let next = day;
      let stay = 0.78;
      let gap = 2.5;
      while (rand() < stay) {
        next += Math.max(1, Math.round(-Math.log(1 - rand()) * gap));
        if (next > DAYS) break;
        signedUp = visit(visitor, place, next, signedUp);
        stay *= 0.93;
        gap *= 1.25;
      }
    }
  }
  return rows;
}

const MEMBERS: { name: string; anonymous?: boolean; shape: Shape }[] = [
  { name: "Maya Okafor", shape: { perDay: 520, bounce: 0.46, loyal: 0.3, spike: 23 } },
  { name: "Arjun Mehta", shape: { perDay: 410, bounce: 0.38, loyal: 0.42, spike: 51 } },
  {
    name: "Lena Fischer",
    anonymous: true,
    shape: { perDay: 300, bounce: 0.5, loyal: 0.25, spike: 9 },
  },
  { name: "Theo Nakamura", shape: { perDay: 190, bounce: 0.24, loyal: 0.55, spike: 40 } },
  { name: "Priya Raman", shape: { perDay: 150, bounce: 0.41, loyal: 0.36, spike: 66 } },
  {
    name: "Sam Whitlock",
    anonymous: true,
    shape: { perDay: 120, bounce: 0.3, loyal: 0.48, spike: 17 },
  },
  { name: "Zoe Castillo", shape: { perDay: 90, bounce: 0.18, loyal: 0.6, spike: 33 } },
  { name: "Kofi Mensah", shape: { perDay: 70, bounce: 0.44, loyal: 0.33, spike: 12 } },
  { name: "Ines Duarte", shape: { perDay: 45, bounce: 0.35, loyal: 0.4, spike: 58 } },
  {
    name: "Ravi Chen",
    anonymous: true,
    shape: { perDay: 28, bounce: 0.22, loyal: 0.62, spike: 27 },
  },
  { name: "Noor Haddad", shape: { perDay: 14, bounce: 0.4, loyal: 0.38, spike: 45 } },
  // Too few sessions for the engagement board, to show its minimum.
  { name: "Elliot Park", shape: { perDay: 0.3, bounce: 0.1, loyal: 0.5, spike: 70 } },
];
/** Traffic for the projects of real accounts, biggest first. */
const OWN_SHAPES: Shape[] = [
  { perDay: 260, bounce: 0.33, loyal: 0.45, spike: 19 },
  { perDay: 60, bounce: 0.4, loyal: 0.35, spike: 37 },
];

const sql = connect(url);
await migrate(sql);

async function clear() {
  const seeded = sql`select p.id from projects p join users u on u.id = p.owner_id
                     where u.oauth_sub like 'seed!%'`;
  const [{ n: a }] = await sql`with d as (delete from events where project_id in (${seeded})
                               returning 1) select count(*)::int as n from d`;
  const [{ n: b }] = await sql`with d as (delete from events where visitor_id like 'seed-%'
                               returning 1) select count(*)::int as n from d`;
  const users = await sql`delete from users where oauth_sub like 'seed!%' returning id`;
  return { events: (a as number) + (b as number), members: users.length };
}

async function insert(rows: Row[]) {
  const columns = [
    "project_id",
    "ts",
    "type",
    "name",
    "path",
    "referrer_host",
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "country",
    "timezone",
    "device",
    "browser",
    "os",
    "visitor_id",
    "props",
  ] as const;
  for (let i = 0; i < rows.length; i += 2000) {
    const batch = rows.slice(i, i + 2000).map((r) => ({ ...r, props: r.props ?? null }));
    await sql`insert into events ${sql(batch as never, ...columns)}`;
  }
}

const removed = await clear();
if (process.argv.includes("--clear")) {
  console.log(
    `Removed ${removed.events.toLocaleString()} seeded events and ${removed.members} seeded members.`,
  );
  await sql.end();
  process.exit(0);
}

const now = Date.now();
for (let d = 0; d <= DAYS + 31; d += 28)
  await ensureEventPartition(sql, new Date(now - d * DAY_MS));

let total = 0;
const own = await sql`
  select p.id, p.name from projects p join users u on u.id = p.owner_id
  where u.oauth_sub not like 'seed!%' order by p.created_at desc`;
for (const [i, project] of own.entries()) {
  const rows = generate(
    project.id,
    `own${i}`,
    OWN_SHAPES[Math.min(i, OWN_SHAPES.length - 1)]!,
    now,
  );
  await insert(rows);
  total += rows.length;
  console.log(
    `  ${rows.length.toLocaleString().padStart(8)} events -> your project "${project.name}"`,
  );
}
if (own.length === 0) {
  console.log("  No projects of your own yet: create one, then run this again to fill it.");
}

for (const [i, member] of MEMBERS.entries()) {
  const [user] = await sql`
    insert into users (oauth_sub, email, name, leaderboard_anonymous, created_at)
    values (${`seed!${i}`}, ${`member${i}@seed.invalid`}, ${member.name},
            ${member.anonymous ?? false}, now() - ${DAYS + i} * interval '1 day')
    returning id`;
  const [project] = await sql`
    insert into projects (owner_id, name, write_key, created_at)
    values (${user!.id}, ${`Seeded project ${i + 1}`}, ${`pk_seed_${i}`},
            now() - ${DAYS} * interval '1 day')
    returning id`;
  const rows = generate(project!.id, `m${i}`, member.shape, now);
  await insert(rows);
  total += rows.length;
  console.log(`  ${rows.length.toLocaleString().padStart(8)} events -> ${member.name}`);
}

await sql`analyze events`;
console.log(`Seeded ${total.toLocaleString()} events. Remove them with: npm run seed -- --clear`);
await sql.end();
