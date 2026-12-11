import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createOidcClient } from "./auth/oidc.ts";
import { ConfigError, loadConfig } from "./config.ts";
import {
  connect,
  dropExpiredPartitions,
  ensureUpcomingPartitions,
  migrate,
  type Sql,
} from "./db.ts";
import { openGeo } from "./ingest/derive.ts";
import { MemoryRateLimiter } from "./ingest/ratelimit.ts";
import { LeaderboardCache } from "./leaderboard.ts";
import { WriteKeyCache } from "./routes/ingest.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Daily housekeeping: make sure next month's partition exists and drop expired ones. */
async function maintain(sql: Sql, retentionMonths: number) {
  await ensureUpcomingPartitions(sql);
  const dropped = await dropExpiredPartitions(sql, retentionMonths);
  if (dropped.length) console.log(`Dropped expired event partitions: ${dropped.join(", ")}`);
  await sql`delete from sessions where expires_at < now()`;
}

async function main() {
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }

  const sql = connect(config.databaseUrl);
  const applied = await migrate(sql);
  if (applied.length) console.log(`Applied migrations: ${applied.join(", ")}`);
  await maintain(sql, config.retentionMonths);
  setInterval(() => {
    maintain(sql, config.retentionMonths).catch((err) => console.error("maintenance failed:", err));
  }, DAY_MS).unref();

  console.log(
    config.trustedProxy
      ? "Client IPs are read from X-Forwarded-For (TRUSTED_PROXY=true)."
      : "Client IPs are read from the socket. Set TRUSTED_PROXY=true if behind a reverse proxy.",
  );

  const app = createApp({
    sql,
    config,
    oidc: createOidcClient(config),
    rateLimiter: new MemoryRateLimiter(config.rateLimitPerMinute),
    geo: await openGeo(config.geoipDbPath),
    writeKeys: new WriteKeyCache(sql),
    leaderboard: new LeaderboardCache(sql),
  });
  serve({ fetch: app.fetch, port: config.port }, (info) => {
    console.log(`Listening on http://localhost:${info.port}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
