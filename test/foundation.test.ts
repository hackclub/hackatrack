import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.ts";
import {
  dropExpiredPartitions,
  ensureEventPartition,
  ensureUpcomingPartitions,
  migrate,
  type Sql,
} from "../src/db.ts";
import { testDatabaseUrl } from "./global-setup.ts";
import { makeApp, useDb } from "./helpers.ts";

const sql = useDb();

describe("config", () => {
  it("names the missing variable when DATABASE_URL is unset", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it("applies defaults", () => {
    const c = loadConfig({
      DATABASE_URL: "postgres://x",
      BASE_URL: "http://localhost:3000/",
      HCA_CLIENT_ID: "a",
      HCA_CLIENT_SECRET: "b",
      SUPERADMIN_SLACK_ID: "U1",
    });
    expect(c).toMatchObject({
      baseUrl: "http://localhost:3000",
      rateLimitPerMinute: 600,
      retentionMonths: 13,
      trustedProxy: false,
      hcaIssuer: "https://auth.hackclub.com",
    });
  });
});

describe("healthz", () => {
  it("returns 200 when the database answers", async () => {
    const res = await makeApp(sql).app.request("/healthz");
    expect(res.status).toBe(200);
  });

  it("returns 503 when the database is down", async () => {
    const broken = (() => Promise.reject(new Error("down"))) as unknown as Sql;
    const res = await makeApp(sql, { sql: broken }).app.request("/healthz");
    expect(res.status).toBe(503);
  });
});

describe("schema", () => {
  it("is idempotent: a second migrate applies nothing", async () => {
    expect(await migrate(sql)).toEqual([]);
  });

  async function user(sub: string) {
    const [u] = await sql`insert into users (oauth_sub, email) values (${sub}, ${`${sub}@x.test`})
                          returning id`;
    return u!.id as string;
  }

  it("rejects a duplicate oauth_sub", async () => {
    await user("a");
    await expect(user("a")).rejects.toThrow(/unique/);
  });

  it("rejects a duplicate project name per owner but allows it across owners", async () => {
    const a = await user("a");
    const b = await user("b");
    await sql`insert into projects (owner_id, name, write_key) values (${a}, 'site', 'k1')`;
    await sql`insert into projects (owner_id, name, write_key) values (${b}, 'site', 'k2')`;
    await expect(
      sql`insert into projects (owner_id, name, write_key) values (${a}, 'site', 'k3')`,
    ).rejects.toThrow(/unique/);
  });

  it("rejects duplicate write keys and token hashes, and defaults projects to shared", async () => {
    const a = await user("a");
    const [p] = await sql`insert into projects (owner_id, name, write_key)
                          values (${a}, 'one', 'k1') returning shared`;
    expect(p!.shared).toBe(true);
    await expect(
      sql`insert into projects (owner_id, name, write_key) values (${a}, 'two', 'k1')`,
    ).rejects.toThrow(/unique/);
    await sql`insert into access_tokens (user_id, name, token_hash) values (${a}, 't', 'h')`;
    await expect(
      sql`insert into access_tokens (user_id, name, token_hash) values (${a}, 'u', 'h')`,
    ).rejects.toThrow(/unique/);
  });
});

describe("migration 003 on a database that already has events", () => {
  it("keeps existing events, leaves the new columns empty, and allows engagement events", async () => {
    // A second copy of the schema, built up to migration 002 and filled before 003 runs.
    const schema = "migration_003_test";
    const scoped = postgres(testDatabaseUrl(), {
      max: 1,
      onnotice: () => {},
      connection: { search_path: schema },
    }) as unknown as Sql;
    const before = await mkdtemp(join(tmpdir(), "migrations-"));
    const migrations = new URL("../migrations/", import.meta.url).pathname;
    try {
      await scoped.unsafe(`drop schema if exists ${schema} cascade; create schema ${schema}`);
      for (const file of ["001_init.sql", "002_leaderboard.sql"]) {
        await cp(join(migrations, file), join(before, file));
      }
      await migrate(scoped, before);
      const ts = new Date("2026-11-15T12:00:00Z");
      await ensureEventPartition(scoped, ts);
      await scoped`insert into events (project_id, ts, type, visitor_id, country, path)
                   values ('00000000-0000-0000-0000-000000000001', ${ts}, 'pageview', 'v1', 'DE', '/a')`;
      await expect(
        scoped`insert into events (project_id, ts, type, visitor_id)
               values ('00000000-0000-0000-0000-000000000001', ${ts}, 'engagement', 'v1')`,
      ).rejects.toThrow(/check/);

      // Every later migration applies too; 003 is the one under test here.
      expect((await migrate(scoped))[0]).toBe("003_geo_engagement.sql");

      expect(await scoped`select * from events`).toMatchObject([
        {
          type: "pageview",
          visitor_id: "v1",
          country: "DE",
          path: "/a",
          region: null,
          city_id: null,
          engaged_seconds: null,
        },
      ]);
      await scoped`insert into events (project_id, ts, type, visitor_id, engaged_seconds)
                   values ('00000000-0000-0000-0000-000000000001', ${ts}, 'engagement', 'v1', 30)`;
      expect(await scoped`select count(*)::int as n from events`).toEqual([{ n: 2 }]);
    } finally {
      await scoped.unsafe(`drop schema if exists ${schema} cascade`);
      await scoped.end();
      await rm(before, { recursive: true, force: true });
    }
  });
});

describe("event partitions", () => {
  const pid = "00000000-0000-0000-0000-000000000001";

  it("stores events from different months in separate partitions", async () => {
    const jan = new Date("2026-01-15T12:00:00Z");
    const feb = new Date("2026-02-15T12:00:00Z");
    expect(await ensureEventPartition(sql, jan)).toBe("events_2026_01");
    expect(await ensureEventPartition(sql, feb)).toBe("events_2026_02");
    for (const ts of [jan, feb]) {
      await sql`insert into events (project_id, ts, type, visitor_id)
                values (${pid}, ${ts}, 'pageview', 'v1')`;
    }
    const rows = await sql`select tableoid::regclass::text as part from events order by ts`;
    expect(rows.map((r) => r.part)).toEqual(["events_2026_01", "events_2026_02"]);
  });

  it("creates the current and next month", async () => {
    await ensureUpcomingPartitions(sql, new Date("2026-12-11T00:00:00Z"));
    await ensureUpcomingPartitions(sql, new Date("2026-12-11T00:00:00Z"));
    const rows = await sql`select tablename from pg_tables where tablename like 'events_2%'
                           order by tablename`;
    expect(rows.map((r) => r.tablename)).toEqual(["events_2026_12", "events_2027_01"]);
  });

  it("drops partitions past the retention window and keeps current ones", async () => {
    const now = new Date("2026-12-11T00:00:00Z");
    const old = new Date("2025-10-20T00:00:00Z"); // 14 months back
    const edge = new Date("2025-11-20T00:00:00Z"); // 13 months back: kept
    for (const d of [old, edge, now]) {
      await ensureEventPartition(sql, d);
      await sql`insert into events (project_id, ts, type, visitor_id)
                values (${pid}, ${d}, 'pageview', 'v1')`;
    }
    expect(await dropExpiredPartitions(sql, 13, now)).toEqual(["events_2025_10"]);
    const left = await sql`select ts from events order by ts`;
    expect(left.map((r) => r.ts.toISOString())).toEqual([edge.toISOString(), now.toISOString()]);
  });
});
