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
  getOverview,
  getRetention,
  getTimeseries,
  isoDay,
  parseRange,
  type Range,
} from "../reports.ts";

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
      description: "Unique visitors, page visits and sessions for a project over a date range.",
      inputSchema: reportInput,
      annotations: readOnly,
    },
    tool(async (args: ReportArgs) => {
      const { project, range } = await scope(args);
      return { ...describeRange(range), ...(await getOverview(sql, project, range)) };
    }),
  );

  server.registerTool(
    "get_timeseries",
    {
      title: "Visitors and page visits per day",
      description: "One entry per UTC day in the range with visitors and page visits.",
      inputSchema: reportInput,
      annotations: readOnly,
    },
    tool(async (args: ReportArgs) => {
      const { project, range } = await scope(args);
      return { ...describeRange(range), days: await getTimeseries(sql, project, range) };
    }),
  );

  server.registerTool(
    "get_breakdown",
    {
      title: "Breakdown by dimension",
      description: `Visitors and page visits grouped by one dimension, most visitors first. Dimensions: ${DIMENSIONS.join(", ")}.`,
      inputSchema: {
        ...reportInput,
        dimension: z.string().describe(`One of: ${DIMENSIONS.join(", ")}`),
        limit: z.number().int().min(1).max(100).optional().describe("Rows to return, default 10"),
      },
      annotations: readOnly,
    },
    tool(async (args: ReportArgs & { dimension: string; limit?: number }) => {
      if (!(DIMENSIONS as readonly string[]).includes(args.dimension)) {
        throw new ToolError(
          `Unknown dimension "${args.dimension}". Accepted dimensions: ${DIMENSIONS.join(", ")}.`,
        );
      }
      const { project, range } = await scope(args);
      const rows = await getBreakdown(
        sql,
        project,
        range,
        args.dimension as Dimension,
        args.limit ?? 10,
      );
      return { ...describeRange(range), dimension: args.dimension, rows };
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
        "Sessions, average page visits per session, average session length in seconds, and the share (0 to 1) of sessions with exactly one page visit. A session ends after 30 minutes without activity.",
      inputSchema: reportInput,
      annotations: readOnly,
    },
    tool(async (args: ReportArgs) => {
      const { project, range } = await scope(args);
      return { ...describeRange(range), ...(await getEngagement(sql, project, range)) };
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
