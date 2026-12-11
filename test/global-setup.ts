import postgres from "postgres";
import { connect, migrate } from "../src/db.ts";

const ADMIN_URL =
  process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres:postgres@localhost:54329/postgres";
export const TEST_DB = "analytics_test";

export function testDatabaseUrl(): string {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${TEST_DB}`;
  return u.toString();
}

/** Recreates the test database from scratch and applies all migrations. */
export default async function setup() {
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop database if exists ${TEST_DB} with (force)`);
    await admin.unsafe(`create database ${TEST_DB}`);
  } catch (err) {
    throw new Error(
      `Could not reach the test Postgres at ${ADMIN_URL}. Run "npm run db:up" first.\n${err}`,
    );
  } finally {
    await admin.end();
  }
  const sql = connect(testDatabaseUrl(), 1);
  await migrate(sql);
  await sql.end();
}
