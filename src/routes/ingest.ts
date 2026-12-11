import { Hono } from "hono";
import { isbot } from "isbot";
import { z } from "zod";
import type { Deps } from "../app.ts";
import type { Sql } from "../db.ts";
import { clientIp, pageInfo, parseUserAgent, referrerHost } from "../ingest/derive.ts";

export const MAX_BODY_BYTES = 8 * 1024;

const short = (max: number) => z.string().max(max);

const eventSchema = z
  .object({
    key: short(100).min(1),
    type: z.enum(["pageview", "custom"]),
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
  })
  .refine((e) => e.type !== "custom" || e.name, { message: "custom events need a name" });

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
    const parsed = eventSchema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `invalid event: ${issue?.path.join(".")} ${issue?.message}` }, 400);
    }
    const e = parsed.data;

    const project = await deps.writeKeys.get(e.key);
    if (!project) return c.json({ error: "unknown write key" }, 401);

    const origin = c.req.header("origin");
    if (origin && project.allowedOrigins.length > 0 && !project.allowedOrigins.includes(origin)) {
      return c.json({ error: "origin not allowed for this project" }, 403);
    }

    const ua = c.req.header("user-agent");
    // Crawlers that run page scripts are dropped. Requests without an Origin are
    // server or native clients using the HTTP API on purpose, so they are kept.
    if (origin && isbot(ua)) return c.body(null, 202);

    const page = pageInfo(e.url);
    const agent = parseUserAgent(ua);
    const country = deps.geo.country(ip, e.timezone);
    // The IP and user-agent go no further than this point.

    await deps.sql`
      insert into events (project_id, type, name, path, referrer_host, utm_source, utm_medium,
                          utm_campaign, country, timezone, device, browser, os, visitor_id, props)
      values (${project.projectId}, ${e.type}, ${e.type === "custom" ? (e.name ?? null) : null},
              ${e.path ?? page.path}, ${referrerHost(e.referrer, e.url)},
              ${e.utm_source ?? page.utmSource}, ${e.utm_medium ?? page.utmMedium},
              ${e.utm_campaign ?? page.utmCampaign}, ${country}, ${e.timezone ?? null},
              ${agent.device}, ${agent.browser}, ${agent.os}, ${e.visitor},
              ${e.props ? deps.sql.json(e.props as never) : null})`;
    return c.body(null, 202);
  });

  return app;
}
