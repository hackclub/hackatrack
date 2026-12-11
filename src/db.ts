import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

export type Sql = postgres.Sql;

export function connect(databaseUrl: string, max = 10): Sql {
  return postgres(databaseUrl, { max, onnotice: () => {} });
}

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

/** Applies every not-yet-applied migrations/*.sql file in name order, one transaction each. */
export async function migrate(sql: Sql, dir = MIGRATIONS_DIR): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  await sql.begin(async (tx) => {
    // One migrator at a time, even if several instances start together.
    await tx`select pg_advisory_xact_lock(727274001)`;
    await tx`create table if not exists schema_migrations (
      name text primary key, applied_at timestamptz not null default now())`;
    const done = new Set((await tx`select name from schema_migrations`).map((r) => r.name));
    for (const file of files) {
      if (done.has(file)) continue;
      await tx.unsafe(await readFile(join(dir, file), "utf8"));
      await tx`insert into schema_migrations (name) values (${file})`;
      applied.push(file);
    }
  });
  return applied;
}

function monthStart(d: Date, offset = 0): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1));
}

function partitionName(month: Date): string {
  const y = month.getUTCFullYear();
  const m = String(month.getUTCMonth() + 1).padStart(2, "0");
  return `events_${y}_${m}`;
}

/** Creates the monthly events partition containing `date` if it does not exist. */
export async function ensureEventPartition(sql: Sql, date: Date): Promise<string> {
  const from = monthStart(date);
  const to = monthStart(date, 1);
  const name = partitionName(from);
  // Identifiers and bounds are built from numbers only, so unsafe() cannot be injected.
  await sql.unsafe(
    `create table if not exists ${name} partition of events
     for values from ('${from.toISOString()}') to ('${to.toISOString()}')`,
  );
  return name;
}

/** Ensures partitions for the current and next month so inserts never miss one. */
export async function ensureUpcomingPartitions(sql: Sql, now = new Date()): Promise<void> {
  await ensureEventPartition(sql, now);
  await ensureEventPartition(sql, monthStart(now, 1));
}

/**
 * Drops every monthly partition that lies entirely before the retention cutoff.
 * The cutoff is the start of the month `retentionMonths` months before `now`, so
 * events are kept for at least the full retention window.
 */
export async function dropExpiredPartitions(
  sql: Sql,
  retentionMonths: number,
  now = new Date(),
): Promise<string[]> {
  const cutoff = partitionName(monthStart(now, -retentionMonths));
  const rows = await sql<{ name: string }[]>`
    select c.relname as name
    from pg_inherits i
    join pg_class c on c.oid = i.inhrelid
    join pg_class p on p.oid = i.inhparent
    where p.relname = 'events' and c.relname ~ '^events_[0-9]{4}_[0-9]{2}$'`;
  const dropped: string[] = [];
  for (const { name } of rows) {
    if (name < cutoff) {
      await sql.unsafe(`drop table ${name}`);
      dropped.push(name);
    }
  }
  return dropped.sort();
}
