import { type Context, Hono } from "hono";
import { API_BASE, buildOpenApi, OPERATIONS } from "../api/openapi.ts";
import { ERROR_CODES, type ErrorCode } from "../api/schema.ts";
import type { Deps } from "../app.ts";
import { authenticate, type Env } from "../auth/viewer.ts";
import { listProjectsOf, resolveProject, type VisibleProject } from "../projects.ts";
import { loadReports, REPORT_SECTIONS, type ReportSection } from "../report-loader.ts";
import { getOverview, isoDay, parseRange, type Range, RangeError_ } from "../reports.ts";
import { getVerifiedRevenue } from "../revenue.ts";

const DAY_MS = 86_400_000;

class ApiError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const fail = (c: Context, code: ErrorCode, message: string) =>
  c.json({ error: { code, message } }, ERROR_CODES[code]);

/** One body for every reason a project is not there, so the reasons cannot be told apart. */
const NOT_FOUND = "No such project.";

/** Fields are named one by one, so nothing else about a project can leave by accident. */
const describeProject = (p: VisibleProject) => ({
  id: p.id,
  name: p.name,
  shared: p.shared,
  createdAt: p.createdAt.toISOString(),
});

const describeRange = (range: Range) => ({
  from: isoDay(range.from),
  to: isoDay(new Date(range.to.getTime() - DAY_MS)),
});

/**
 * The read-only JSON API. It adds no access rule of its own: the caller is whoever the
 * token belongs to, and what they may read is what resolveProject and listProjectsOf allow.
 */
export function apiRoutes(deps: Deps) {
  const { sql, config } = deps;
  const app = new Hono<Env>();
  const document = buildOpenApi(config.baseUrl, config.apiRateLimitPerMinute);

  const range = (c: Context, now: Date): Range => {
    try {
      return parseRange(c.req.query("from"), c.req.query("to"), config.retentionMonths, now);
    } catch (err) {
      if (err instanceof RangeError_) throw new ApiError("invalid_request", err.message);
      throw err;
    }
  };

  // Read-only: nothing under this path accepts a method that could change data.
  app.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      c.header("allow", "GET, HEAD");
      return fail(c, "method_not_allowed", "The API is read-only. Use GET.");
    }
    await next();
  });

  app.get("/openapi.json", (c) => c.json(document));

  app.use("/users/*", async (c, next) => {
    const viewer = await authenticate(deps, c);
    // Tokens only: a browser session must not be usable here by a cross-site request.
    if (viewer?.via !== "token" || !viewer.tokenId) {
      c.header("www-authenticate", 'Bearer realm="hack-a-track"');
      return fail(
        c,
        "unauthenticated",
        "Send a personal access token as a Bearer token. Create one under Tokens & MCP.",
      );
    }
    // Counted per token, and only once the token is known to be valid.
    const hit = deps.apiLimiter.hit(viewer.tokenId);
    if (!hit.allowed) {
      c.header("retry-after", String(hit.retryAfterSeconds));
      return fail(
        c,
        "rate_limited",
        `This token is limited to ${config.apiRateLimitPerMinute} requests a minute. Try again in ${hit.retryAfterSeconds} seconds.`,
      );
    }
    c.set("viewer", viewer);
    await next();
  });

  const handlers: Record<string, (c: Context<Env>) => Promise<Response>> = {
    async getAllProjects(c) {
      const userId = c.req.param("userId") ?? "";
      const dates = range(c, new Date());
      const projects = await listProjectsOf(sql, c.var.viewer, userId);
      const totals = await Promise.all(projects.map((p) => getOverview(sql, p, dates)));
      const revenue = await Promise.all(projects.map((p) => getVerifiedRevenue(sql, p, dates)));
      return c.json({
        user: { id: userId },
        range: describeRange(dates),
        projects: projects.map((p, i) => {
          const r = revenue[i]!;
          return {
            ...describeProject(p),
            totals: totals[i],
            // The headline figures only; getProjectById has the rest.
            revenue: {
              connected: r.connected,
              netUsd: r.netUsd,
              payments: r.payments,
              lastSyncedAt: r.lastSyncedAt,
            },
          };
        }),
      });
    },

    async getProjectById(c) {
      const now = new Date();
      // Input is checked before the project is looked up, so an error never depends on it.
      const dates = range(c, now);
      const names = (c.req.query("include") ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const unknown = names.filter((n) => !(REPORT_SECTIONS as string[]).includes(n));
      if (unknown.length > 0) {
        throw new ApiError(
          "invalid_request",
          `Unknown report "${unknown[0]}". Accepted names for include: ${REPORT_SECTIONS.join(", ")}.`,
        );
      }
      const sections = names.length > 0 ? (names as ReportSection[]) : REPORT_SECTIONS;

      const project = await resolveProject(sql, c.var.viewer, c.req.param("projectId") ?? "");
      if (!project || project.ownerSub !== c.req.param("userId")) {
        return fail(c, "not_found", NOT_FOUND);
      }
      const reports = await loadReports(sql, project, dates, sections, {
        minVisitors: config.geoMinVisitors,
        now,
      });
      return c.json({
        project: {
          ...describeProject(project),
          owner: { id: project.ownerSub, name: project.ownerName },
        },
        range: describeRange(dates),
        reports,
      });
    },
  };

  for (const op of OPERATIONS) {
    const handler = handlers[op.operationId];
    if (!handler) throw new Error(`No handler for API operation ${op.operationId}`);
    app[op.method](op.route, handler);
  }

  // A catch-all rather than notFound, which a mounted app does not get to answer.
  app.all("*", (c) => fail(c, "not_found", `No such endpoint. See ${API_BASE}/openapi.json.`));
  app.onError((err, c) => {
    if (err instanceof ApiError) return fail(c, err.code, err.message);
    throw err;
  });

  return app;
}
