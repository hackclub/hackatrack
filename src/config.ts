import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0"])
  .default("false")
  .transform((v) => v === "true" || v === "1");

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  BASE_URL: z
    .string()
    .url()
    .transform((u) => u.replace(/\/+$/, "")),
  PORT: z.coerce.number().int().positive().default(3000),
  HCA_CLIENT_ID: z.string().min(1),
  HCA_CLIENT_SECRET: z.string().min(1),
  HCA_ISSUER: z
    .string()
    .url()
    .default("https://auth.hackclub.com")
    .transform((u) => u.replace(/\/+$/, "")),
  SUPERADMIN_SLACK_ID: z.string().min(1),
  TRUSTED_PROXY: bool,
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
  API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(120),
  RETENTION_MONTHS: z.coerce.number().int().positive().default(13),
  GEOIP_DB_PATH: z.string().optional(),
  GEO_MIN_VISITORS: z.coerce.number().int().positive().default(5),
  STRIPE_KEY_ENCRYPTION_KEY: z
    .string()
    .optional()
    .transform((v) => (v ? Buffer.from(v, "base64") : undefined))
    .refine((v) => !v || v.length === 32, "must be 32 random bytes, base64-encoded"),
  STRIPE_ALLOW_TEST_KEYS: bool,
  NODE_ENV: z.string().optional(),
});

export type Config = {
  databaseUrl: string;
  baseUrl: string;
  port: number;
  hcaClientId: string;
  hcaClientSecret: string;
  hcaIssuer: string;
  superadminSlackId: string;
  trustedProxy: boolean;
  rateLimitPerMinute: number;
  /** API requests accepted from one access token per minute. */
  apiRateLimitPerMinute: number;
  retentionMonths: number;
  geoipDbPath?: string;
  /** A region or city is named in reports only with at least this many visitors. */
  geoMinVisitors: number;
  /** Encrypts stored Stripe keys. Verified revenue is off without it. */
  stripeEncryptionKey?: Buffer;
  /** For the integration check only: accept test-mode keys and payments. Never in production. */
  stripeAllowTestKeys: boolean;
};

export class ConfigError extends Error {}

/** Reads configuration from the environment; throws ConfigError naming every bad variable. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new ConfigError(
      `Invalid configuration. Set these environment variables (see .env.example):\n${lines.join("\n")}`,
    );
  }
  const e = parsed.data;
  if (e.STRIPE_ALLOW_TEST_KEYS && e.NODE_ENV === "production") {
    throw new ConfigError(
      "STRIPE_ALLOW_TEST_KEYS is for testing only and cannot be set when NODE_ENV is production.",
    );
  }
  return {
    databaseUrl: e.DATABASE_URL,
    baseUrl: e.BASE_URL,
    port: e.PORT,
    hcaClientId: e.HCA_CLIENT_ID,
    hcaClientSecret: e.HCA_CLIENT_SECRET,
    hcaIssuer: e.HCA_ISSUER,
    superadminSlackId: e.SUPERADMIN_SLACK_ID,
    trustedProxy: e.TRUSTED_PROXY,
    rateLimitPerMinute: e.RATE_LIMIT_PER_MINUTE,
    apiRateLimitPerMinute: e.API_RATE_LIMIT_PER_MINUTE,
    retentionMonths: e.RETENTION_MONTHS,
    geoipDbPath: e.GEOIP_DB_PATH,
    geoMinVisitors: e.GEO_MIN_VISITORS,
    stripeEncryptionKey: e.STRIPE_KEY_ENCRYPTION_KEY,
    stripeAllowTestKeys: e.STRIPE_ALLOW_TEST_KEYS,
  };
}
