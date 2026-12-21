import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createOidcClient } from "./auth/oidc.ts";
import { ConfigError, loadConfig } from "./config.ts";
import {
  connect,
  dropExpiredPartitions,
  ensureEventPartition,
  ensureUpcomingPartitions,
  migrate,
  type Sql,
} from "./db.ts";
import { openGeo } from "./ingest/derive.ts";
import { PlaceRegistry } from "./ingest/places.ts";
import { MemoryRateLimiter } from "./ingest/ratelimit.ts";
import { LeaderboardCache } from "./leaderboard.ts";
import { deleteExpiredSales } from "./revenue.ts";
import { WriteKeyCache } from "./routes/ingest.ts";
import { createStripeReader } from "./stripe/client.ts";
import { refreshRates } from "./stripe/fx.ts";
import { deleteExpiredPayments, StripeService, SYNC_DAYS } from "./stripe/service.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Daily, when verified revenue is on: new exchange rates, then a longer look back at Stripe. */
async function maintainRevenue(sql: Sql, stripe: StripeService) {
  // Rates first, so payments read in the same run can be converted.
  await refreshRates(sql).catch((err) => console.error("exchange rates not refreshed:", err));
  await stripe.syncAll(SYNC_DAYS.daily);
}

/** Daily housekeeping: make sure next month's partition exists and drop expired ones. */
async function maintain(sql: Sql, retentionMonths: number) {
  await ensureUpcomingPartitions(sql);
  // Engagement events are dated back by up to a day, which can fall in last month.
  await ensureEventPartition(sql, new Date(Date.now() - DAY_MS));
  const dropped = await dropExpiredPartitions(sql, retentionMonths);
  if (dropped.length) console.log(`Dropped expired event partitions: ${dropped.join(", ")}`);
  await sql`delete from sessions where expires_at < now()`;
  await deleteExpiredSales(sql, retentionMonths);
  await deleteExpiredPayments(sql, retentionMonths);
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

  let stripe: StripeService | null = null;
  if (config.stripeEncryptionKey) {
    stripe = new StripeService(
      sql,
      createStripeReader(),
      config.stripeEncryptionKey,
      config.stripeAllowTestKeys,
    );
    const revenue = stripe;
    const daily = () =>
      maintainRevenue(sql, revenue).catch((err) => console.error("revenue job failed:", err));
    const hourly = () =>
      revenue
        .syncAll(SYNC_DAYS.hourly)
        .catch((err) => console.error("hourly Stripe sync failed:", err));
    // Not awaited: startup does not wait on Stripe or the rate source.
    void daily();
    setInterval(daily, DAY_MS).unref();
    setInterval(hourly, HOUR_MS).unref();
    if (config.stripeAllowTestKeys) {
      console.log("STRIPE_ALLOW_TEST_KEYS is on: test-mode Stripe keys and payments are accepted.");
    }
  } else {
    console.log(
      "Verified revenue is off: STRIPE_KEY_ENCRYPTION_KEY is not set. Reported sales still work.",
    );
  }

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
    apiLimiter: new MemoryRateLimiter(config.apiRateLimitPerMinute),
    geo: await openGeo(config.geoipDbPath),
    places: new PlaceRegistry(sql),
    writeKeys: new WriteKeyCache(sql),
    leaderboard: new LeaderboardCache(sql),
    stripe,
  });
  serve({ fetch: app.fetch, port: config.port }, (info) => {
    console.log(`Listening on http://localhost:${info.port}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
