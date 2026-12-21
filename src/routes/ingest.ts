import { Hono } from "hono";
import { isbot } from "isbot";
import { z } from "zod";
import type { Deps } from "../app.ts";
import type { Sql } from "../db.ts";
import { clientIp, pageInfo, parseUserAgent, referrerHost } from "../ingest/derive.ts";
import { isCurrency, MAX_SALE_AMOUNT } from "../revenue.ts";

export const MAX_BODY_BYTES = 8 * 1024;
/** The most visible time one engagement event can add: a tab left open is not attention. */
export const MAX_ENGAGED_SECONDS = 30 * 60;
/** How far back an engagement event may be dated to sit beside its page visit. */
const MAX_ELAPSED_SECONDS = 24 * 60 * 60;
/**
 * An engagement event is dated this long after its page visit rather than at the
 * same instant, so a slow page-visit request cannot make it sort before the visit
 * and be credited to the visitor's previous session.
 */
export const ENGAGEMENT_LAG_SECONDS = 2;

const short = (max: number) => z.string().max(max);

const eventSchema = z
  .object({
    key: short(100).min(1),
    type: z.enum(["pageview", "custom", "engagement"]),
    visitor: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/),
    name: short(100).min(1).optional(),
    /** Full page URL; the snippet sends this. Path and UTM tags are taken from it. */
    url: short(2048).optional(),
    /** For clients without a URL, such as native apps. */
    path: short(2048).optional(),
    referrer: short(2048).optional(),
    utm_source: short(200).optional(),
    utm_medium: short(200).optional(),
    utm_campaign: short(200).optional(),
    timezone: short(64).optional(),
    props: z.record(z.string(), z.unknown()).optional(),
    /** Engagement only: seconds the page was visible since the last engagement event. */
    seconds: z.number().positive().optional(),
    /** Engagement only: seconds since the page visit this time belongs to was sent. */
    elapsed: z.number().min(0).optional(),
  })
  .refine((e) => e.type !== "custom" || e.name, { message: "custom events need a name" })
  .refine((e) => e.type !== "engagement" || e.seconds !== undefined, {
    path: ["seconds"],
    message: "is required for engagement events and must be greater than zero",
  });

/** A sale the project reports about itself. It has no page and needs no visitor. */
const saleSchema = z.object({
  key: short(100).min(1),
  type: z.literal("sale"),
  /** In the currency's smallest unit: 1999 is 19.99 USD, and 1999 JPY. */
  amount: z.number().int().positive().max(MAX_SALE_AMOUNT),
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .transform((c) => c.toUpperCase())
    .refine(isCurrency, { message: "is not a known three-letter currency code" }),
  /** The sender's own ID for the sale. A repeated ID is counted once. */
  id: short(100).min(1).optional(),
  visitor: z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{1,64}$/)
    .optional(),
});

type KeyEntry = { projectId: string; allowedOrigins: string[] } | null;

/** Short-lived cache of write key lookups, including misses, so floods of bad keys stay cheap. */
export class WriteKeyCache {
  private entries = new Map<string, { value: KeyEntry; expires: number }>();

  constructor(
    private readonly sql: Sql,
    private readonly ttlMs = 30_000,
    private readonly maxEntries = 10_000,
  ) {}

  async get(key: string, now = Date.now()): Promise<KeyEntry> {
    const hit = this.entries.get(key);
    if (hit && hit.expires > now) return hit.value;
    const [row] = await this.sql<{ projectId: string; allowedOrigins: string[] }[]>`
      select id as "projectId", allowed_origins as "allowedOrigins"
      from projects where write_key = ${key}`;
    if (this.entries.size >= this.maxEntries) this.entries.clear();
    const value = row ?? null;
    this.entries.set(key, { value, expires: now + this.ttlMs });
    return value;
  }

  /** Called after any project change so rotations, deletions and origin edits apply at once. */
  clear() {
    this.entries.clear();
  }
}

export function ingestRoutes(deps: Deps) {
  const app = new Hono();

  // Any site may send events; the body is text/plain so browsers skip the preflight.
  app.use("*", async (c, next) => {
    c.header("access-control-allow-origin", "*");
    await next();
  });
  app.options("/", (c) => {
    c.header("access-control-allow-methods", "POST, OPTIONS");
    c.header("access-control-allow-headers", "content-type");
    c.header("access-control-max-age", "86400");
    return c.body(null, 204);
  });

  app.post("/", async (c) => {
    const ip = clientIp(c, deps.config.trustedProxy);
    const limit = deps.rateLimiter.hit(ip);
    if (!limit.allowed) {
      c.header("retry-after", String(limit.retryAfterSeconds));
      return c.json({ error: "rate limited" }, 429);
    }

    if (Number(c.req.header("content-length") ?? 0) > MAX_BODY_BYTES) {
      return c.json({ error: "event too large" }, 413);
    }
    const raw = await c.req.text();
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return c.json({ error: "event too large" }, 413);

    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return c.json({ error: "body must be JSON" }, 400);
    }
    const isSale = (json as { type?: unknown } | null)?.type === "sale";
    const parsed = (isSale ? saleSchema : eventSchema).safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json(
        {
          error: `invalid ${isSale ? "sale" : "event"}: ${issue?.path.join(".")} ${issue?.message}`,
        },
        400,
      );
    }

    const project = await deps.writeKeys.get(parsed.data.key);
    if (!project) return c.json({ error: "unknown write key" }, 401);

    const origin = c.req.header("origin");
    if (origin && project.allowedOrigins.length > 0 && !project.allowedOrigins.includes(origin)) {
      return c.json({ error: "origin not allowed for this project" }, 403);
    }

    const ua = c.req.header("user-agent");
    // Crawlers that run page scripts are dropped. Requests without an Origin are
    // server or native clients using the HTTP API on purpose, so they are kept.
    if (origin && isbot(ua)) return c.body(null, 202);

    if (parsed.data.type === "sale") {
      const sale = parsed.data;
      // Sending the same sale ID again is accepted and changes nothing.
      await deps.sql`
        insert into reported_sales (project_id, amount, currency, sale_id, visitor_id)
        values (${project.projectId}, ${sale.amount}, ${sale.currency}, ${sale.id ?? null},
                ${sale.visitor ?? null})
        on conflict (project_id, sale_id) do nothing`;
      return c.body(null, 202);
    }
    const e = parsed.data;

    const page = pageInfo(e.url);
    const agent = parseUserAgent(ua);
    const place = deps.geo.locate(ip, e.timezone);
    // The IP and user-agent go no further than this point.
    await deps.places.remember(place);

    const engagement = e.type === "engagement";
    // Dated back to its page visit, so it lands in that visit's session even when
    // the tab is closed hours later.
    const back = engagement
      ? Math.max(0, Math.min(e.elapsed ?? 0, MAX_ELAPSED_SECONDS) - ENGAGEMENT_LAG_SECONDS)
      : 0;
    const ts = new Date(Date.now() - back * 1000);
    const engagedSeconds = engagement
      ? Math.min(MAX_ENGAGED_SECONDS, Math.max(1, Math.round(e.seconds ?? 0)))
      : null;

    await deps.sql`
      insert into events (project_id, ts, type, name, path, referrer_host, utm_source, utm_medium,
                          utm_campaign, country, region, city_id, timezone, device, browser, os,
                          visitor_id, props, engaged_seconds)
      values (${project.projectId}, ${ts}, ${e.type},
              ${e.type === "custom" ? (e.name ?? null) : null},
              ${e.path ?? page.path}, ${referrerHost(e.referrer, e.url)},
              ${e.utm_source ?? page.utmSource}, ${e.utm_medium ?? page.utmMedium},
              ${e.utm_campaign ?? page.utmCampaign}, ${place.country},
              ${place.region?.code ?? null}, ${place.city?.id ?? null}, ${e.timezone ?? null},
              ${agent.device}, ${agent.browser}, ${agent.os}, ${e.visitor},
              ${e.props && !engagement ? deps.sql.json(e.props as never) : null},
              ${engagedSeconds})`;
    return c.body(null, 202);
  });

  return app;
}
