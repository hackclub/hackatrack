import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { API_BASE } from "./api/openapi.ts";
import type { OidcClient } from "./auth/oidc.ts";
import type { Config } from "./config.ts";
import type { Sql } from "./db.ts";
import type { Geo } from "./ingest/derive.ts";
import type { PlaceRegistry } from "./ingest/places.ts";
import type { RateLimiter } from "./ingest/ratelimit.ts";
import type { LeaderboardCache } from "./leaderboard.ts";
import { apiRoutes } from "./routes/api.ts";
import { authRoutes } from "./routes/auth.tsx";
import { docsRoutes } from "./routes/docs.tsx";
import { ingestRoutes, type WriteKeyCache } from "./routes/ingest.ts";
import { leaderboardRoutes } from "./routes/leaderboard.tsx";
import { mcpRoutes } from "./routes/mcp.ts";
import { reportRoutes } from "./routes/reports.tsx";
import { webRoutes } from "./routes/web.tsx";
import type { StripeService } from "./stripe/service.ts";
import { WORLD_MAP_SVG } from "./views/geography.tsx";
import { STYLES } from "./views/layout.tsx";

export type Deps = {
  sql: Sql;
  config: Config;
  oidc: OidcClient;
  rateLimiter: RateLimiter;
  /** Counts API requests per access token. */
  apiLimiter: RateLimiter;
  geo: Geo;
  places: PlaceRegistry;
  writeKeys: WriteKeyCache;
  leaderboard: LeaderboardCache;
  /** Verified revenue. Null when no encryption key is configured, which turns it off. */
  stripe: StripeService | null;
};

const TRACKER = readFileSync(new URL("../tracker/t.min.js", import.meta.url), "utf8");

export function createApp(deps: Deps) {
  const app = new Hono();

  app.get("/healthz", async (c) => {
    try {
      await deps.sql`select 1`;
      return c.json({ ok: true });
    } catch {
      return c.json({ ok: false, error: "database unavailable" }, 503);
    }
  });

  app.get("/t.js", (c) => {
    c.header("content-type", "text/javascript; charset=utf-8");
    c.header("cache-control", "public, max-age=86400");
    c.header("access-control-allow-origin", "*");
    return c.body(TRACKER);
  });

  app.get("/app.css", (c) => {
    c.header("content-type", "text/css; charset=utf-8");
    c.header("cache-control", "public, max-age=3600");
    return c.body(STYLES);
  });

  // Country outlines for the dashboard map, referenced from pages with <use>.
  app.get("/world-map.svg", (c) => {
    c.header("content-type", "image/svg+xml; charset=utf-8");
    c.header("cache-control", "public, max-age=86400");
    return c.body(WORLD_MAP_SVG);
  });

  app.route("/ingest", ingestRoutes(deps));
  app.route("/auth", authRoutes(deps));
  app.route("/mcp", mcpRoutes(deps));
  app.route(API_BASE, apiRoutes(deps));
  app.route("/", docsRoutes(deps));
  app.route("/", leaderboardRoutes(deps));
  app.route("/", reportRoutes(deps));
  app.route("/", webRoutes(deps));

  app.onError((err, c) => {
    console.error(err);
    return c.text("Something went wrong on our side.", 500);
  });

  return app;
}
