import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import { z } from "zod";
import type { Deps } from "../app.ts";
import { type Env, requireViewer, type Viewer } from "../auth/viewer.ts";
import { listVisibleProjects, resolveProject, type VisibleProject } from "../projects.ts";
import {
  DIMENSIONS,
  type Dimension,
  getBreakdown,
  getCustomEvents,
  getEngagement,
  getGeography,
  getLifespan,
  getOverview,
  getRetention,
  getTimeseries,
  isoDay,
  PLACE_FORMAT,
  parseRange,
  type Range,
  resolvePlace,
  type VisiblePlace,
} from "../reports.ts";
import { getRevenue } from "../revenue.ts";

/** An error whose message is meant for the calling agent. */
class ToolError extends Error {}

const DAY_MS = 86_400_000;

const projectId = z.string().describe("Project ID from list_projects");
const from = z
  .string()
  .optional()
  .describe("First day, inclusive, as YYYY-MM-DD in UTC. Defaults to 29 days before `to`.");
const to = z
  .string()
  .optional()
  .describe("Last day, inclusive, as YYYY-MM-DD in UTC. Defaults to today.");
const reportInput = { project_id: projectId, from, to };
type ReportArgs = { project_id: string; from?: string; to?: string };

/** Optional narrowing to one place, taken from the output of get_geography. */
const placeInput = {
  country: z
    .string()
    .optional()
    .describe('Two-letter country code such as "DE" to return figures for that country only.'),
  region: z
    .string()
    .optional()
    .describe('Region code from get_geography such as "DE-BE". Needs `country`.'),
  city: z
    .union([z.string(), z.number()])
    .optional()
    .describe("City ID from get_geography. Needs `country`."),
};
type PlaceArgs = { country?: string; region?: string; city?: string | number };

/**
 * Builds the tool set for one request, bound to one viewer. Every tool goes through
 * resolveProject, so visibility is decided exactly as it is for the dashboard, and
 * every tool is read-only.
 */
export function buildMcpServer(deps: Deps, viewer: Viewer): McpServer {
  const { sql, config } = deps;
  const server = new McpServer({ name: "hack-a-track", version: "0.1.0" });

  async function scope(args: ReportArgs): Promise<{ project: VisibleProject; range: Range }> {
    const project = await resolveProject(sql, viewer, args.project_id);
    if (!project) {
      throw new ToolError(
        `No project with id "${args.project_id}" was found. Call list_projects to see the projects you can read.`,
      );
    }
    try {
      return { project, range: parseRange(args.from, args.to, config.retentionMonths) };
    } catch (err) {
      throw new ToolError(err instanceof Error ? err.message : String(err));
    }
  }

  /** As scope, plus the place the caller asked to narrow to, if any. */
  async function placeScope(args: ReportArgs & PlaceArgs) {
    const { project, range } = await scope(args);
    if (args.country === undefined) {
      if (args.region !== undefined || args.city !== undefined) {
        throw new ToolError(`A region or city needs its country. A place is ${PLACE_FORMAT}.`);
      }
      return { project, range, place: undefined as VisiblePlace | undefined };
    }
    const resolved = await resolvePlace(
      sql,
      project,
      range,
      {
        country: args.country,
        region: args.region,
        city: args.city === undefined ? undefined : String(args.city),
      },
      config.geoMinVisitors,
    );
    if (resolved.ok) return { project, range, place: resolved.place };
    throw new ToolError(
      resolved.reason === "too_few"
        ? `There are not enough visitors to report on that place: a region or city needs at least ${config.geoMinVisitors} visitors in the date range. Use its country, or a longer range.`
        : `That is not a place this project can be narrowed to. A place is ${PLACE_FORMAT}.`,
    );
  }

  const describePlace = (place: VisiblePlace | undefined) =>
    place
      ? {
          place: {
            country: place.country,
            region: place.region?.code ?? null,
            city: place.city?.id ?? null,
            name: [place.city?.name, place.region?.name, place.countryName]
              .filter(Boolean)
              .join(", "),
          },
        }
      : {};

  const describeRange = (range: Range) => ({
    from: isoDay(range.from),
    to: isoDay(new Date(range.to.getTime() - DAY_MS)),
  });

  const ok = (data: Record<string, unknown>) => ({
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  });

  /** Turns ToolErrors into tool results the agent can read and act on. */
  const tool = <A>(handler: (args: A) => Promise<Record<string, unknown>>) => {
    return async (args: A) => {
      try {
        return ok(await handler(args));
      } catch (err) {
        if (!(err instanceof ToolError)) throw err;
        return { isError: true, content: [{ type: "text" as const, text: err.message }] };
      }
    };
  };

  const readOnly = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    "list_projects",
    {
      title: "List projects",
      description:
        "Lists the Hack a Track projects you can read: your own, plus projects shared with the Hack Club team if you are an admin.",
      inputSchema: {},
      annotations: readOnly,
    },
    tool(async () => ({
      projects: (await listVisibleProjects(sql, viewer)).map((p) => ({
        id: p.id,
        name: p.name,
        shared: p.shared,
        owned_by_you: p.ownerId === viewer.id,
        owner: p.ownerName || p.ownerEmail,
      })),
    })),
  );

  server.registerTool(
    "get_overview",
    {
      title: "Audience totals",
      description:
        "Unique visitors, page visits and sessions for a project over a date range, optionally for one place.",
      inputSchema: { ...reportInput, ...placeInput },
      annotations: readOnly,
    },
    tool(async (args: ReportArgs & PlaceArgs) => {
      const { project, range, place } = await placeScope(args);
      return {
        ...describeRange(range),
        ...describePlace(place),
        ...(await getOverview(sql, project, range, place)),
      };
    }),
  );

  server.registerTool(
    "get_timeseries",
    {
      title: "Visitors and page visits per day",
      description:
        "One entry per UTC day in the range with visitors and page visits, optionally for one place.",
      inputSchema: { ...reportInput, ...placeInput },
      annotations: readOnly,
    },
    tool(async (args: ReportArgs & PlaceArgs) => {
      const { project, range, place } = await placeScope(args);
      return {
        ...describeRange(range),
        ...describePlace(place),
        days: await getTimeseries(sql, project, range, place),
      };
    }),
  );

  server.registerTool(
    "get_breakdown",
    {
      title: "Breakdown by dimension",
      description: `Visitors and page visits grouped by one dimension, most visitors first, optionally for one place. Dimensions: ${DIMENSIONS.join(", ")}. For regions and cities use get_geography.`,
      inputSchema: {
        ...reportInput,
        ...placeInput,
        dimension: z.string().describe(`One of: ${DIMENSIONS.join(", ")}`),
        limit: z.number().int().min(1).max(100).optional().describe("Rows to return, default 10"),
      },
      annotations: readOnly,
    },
    tool(async (args: ReportArgs & PlaceArgs & { dimension: string; limit?: number }) => {
      if (!(DIMENSIONS as readonly string[]).includes(args.dimension)) {
        throw new ToolError(
          `Unknown dimension "${args.dimension}". Accepted dimensions: ${DIMENSIONS.join(", ")}.`,
        );
      }
      const { project, range, place } = await placeScope(args);
      const rows = await getBreakdown(
        sql,
        project,
        range,
        args.dimension as Dimension,
        args.limit ?? 10,
        place,
      );
      return {
        ...describeRange(range),
        ...describePlace(place),
        dimension: args.dimension,
        rows,
      };
    }),
  );

  server.registerTool(
    "get_custom_events",
    {
      title: "Custom event counts",
      description:
        "Each custom event name with how often it occurred and how many visitors triggered it.",
      inputSchema: reportInput,
      annotations: readOnly,
    },
    tool(async (args: ReportArgs) => {
      const { project, range } = await scope(args);
      return { ...describeRange(range), events: await getCustomEvents(sql, project, range) };
    }),
  );

  server.registerTool(
    "get_retention",
    {
      title: "Weekly retention cohorts",
      description:
        "Visitors grouped by the week (starting Monday, UTC) they were first seen, for weeks overlapping the range. returned[k-1] is the share (0 to 1) who came back k weeks later; null means that week has not happened yet.",
      inputSchema: reportInput,
      annotations: readOnly,
    },
    tool(async (args: ReportArgs) => {
      const { project, range } = await scope(args);
      return { ...describeRange(range), cohorts: await getRetention(sql, project, range) };
    }),
  );

  server.registerTool(
    "get_engagement",
    {
      title: "Engagement",
      description:
        "Sessions, average page visits per session, the share (0 to 1) of sessions with exactly one page visit, and time on site, optionally for one place. avgTimeOnSiteSeconds and medianTimeOnSiteSeconds are per session, from how long pages were actually on screen, over the sessions that reported it; measuredShare (0 to 1) says how many did. When estimated is true no session reported it and the figures are the time between each session's first and last event instead, which counts a one-page session as zero. avgSessionSeconds is always that first-to-last time. A session ends after 30 minutes without activity.",
      inputSchema: { ...reportInput, ...placeInput },
      annotations: readOnly,
    },
    tool(async (args: ReportArgs & PlaceArgs) => {
      const { project, range, place } = await placeScope(args);
      return {
        ...describeRange(range),
        ...describePlace(place),
        ...(await getEngagement(sql, project, range, place)),
      };
    }),
  );

  server.registerTool(
    "get_geography",
    {
      title: "Visitors by country, region and city",
      description: `Visitors and page visits by country, with each country's regions beneath it and each region's cities beneath that, most visitors first. A region or city with fewer than ${config.geoMinVisitors} visitors in the range is never named: it is counted in an entry of kind "other" under its parent. Kind "unknown" means the events carry no region or city. A visitor seen in two places is counted in both. The codes and IDs here are what the country, region and city inputs of the other tools accept.`,
      inputSchema: reportInput,
      annotations: readOnly,
    },
    tool(async (args: ReportArgs) => {
      const { project, range } = await scope(args);
      return {
        ...describeRange(range),
        minVisitors: config.geoMinVisitors,
        countries: await getGeography(sql, project, range, config.geoMinVisitors),
      };
    }),
  );

  server.registerTool(
    "get_lifespan",
    {
      title: "How long visitors keep coming back",
      description:
        "For visitors with an event in the range: how many there were, how many were seen on more than one day (returning, returningShare 0 to 1), and the average and median days between first and last visit among those. First and last visit use all retained events, not only the range. Recent visitors have had less time to return, and a visitor who clears browser storage counts as new, so these are lower bounds.",
      inputSchema: reportInput,
      annotations: readOnly,
    },
    tool(async (args: ReportArgs) => {
      const { project, range } = await scope(args);
      return { ...describeRange(range), ...(await getLifespan(sql, project, range)) };
    }),
  );

  server.registerTool(
    "get_revenue",
    {
      title: "Revenue",
      description:
        "What the project earned in the range, in two parts that are never added together. `verified` was read from the project's Stripe account by Hack a Track and cannot be typed in: connected says whether an account is connected (every figure is zero when not), grossUsd, refundedUsd, disputedUsd and netUsd are in US cents at the exchange rate on the day of each payment, payments counts successful payments, unconverted counts those left out of the dollar figures for lack of a rate, and lastSyncedAt says how fresh the figures are. `reported` is sales the project reported about itself, per currency in that currency's smallest unit; nobody has checked them.",
      inputSchema: reportInput,
      annotations: readOnly,
    },
    tool(async (args: ReportArgs) => {
      const { project, range } = await scope(args);
      return { ...describeRange(range), ...(await getRevenue(sql, project, range)) };
    }),
  );

  return server;
}

export function mcpRoutes(deps: Deps) {
  const app = new Hono<Env>();

  app.all("/", requireViewer(deps), async (c) => {
    // Tokens only: a browser session must not be usable here by a cross-site request.
    if (c.var.viewer.via !== "token") {
      c.header("www-authenticate", 'Bearer realm="hack-a-track"');
      return c.json(
        { error: "unauthenticated: send a personal access token as a Bearer token" },
        401,
      );
    }
    // Stateless: a fresh server and transport per request, nothing kept between calls.
    const server = buildMcpServer(deps, c.var.viewer);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });

  return app;
}
