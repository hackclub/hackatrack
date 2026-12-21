import { z } from "zod";
import { REPORT_SECTIONS } from "../report-loader.ts";
import {
  ERROR_CODES,
  type ErrorCode,
  ErrorSchema,
  PARAMETERS,
  ProjectDetailSchema,
  ProjectListSchema,
} from "./schema.ts";

export const API_BASE = "/api/v1";

type Json = Record<string, unknown>;
const jsonSchema = (schema: z.ZodType): Json => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema) as Json;
  return rest;
};

export type Operation = {
  operationId: string;
  method: "get";
  /** As registered on the router, e.g. /users/:userId/projects. */
  route: string;
  /** As OpenAPI writes it, e.g. /users/{userId}/projects. */
  path: string;
  summary: string;
  description: string;
  parameters: (keyof typeof PARAMETERS)[];
  response: z.ZodType;
  errors: ErrorCode[];
  example: { path: string; query: string; body: unknown };
};

const RULES =
  "You get data when the project belongs to the user in the address and you are allowed to see it: " +
  "it is your own project, or you are a Hack Club admin and its owner has shared it.";

const EXAMPLE_TOTALS = { visitors: 412, pageviews: 1630, sessions: 598 };
const EXAMPLE_PROJECT = {
  id: PARAMETERS.projectId.example,
  name: "My YSWS site",
  shared: true,
  createdAt: "2026-10-02T15:04:05.000Z",
};
const EXAMPLE_RANGE = { from: "2026-12-01", to: "2026-12-10" };

/** Every operation under /api/v1. The router, the OpenAPI document and the docs page read this list. */
export const OPERATIONS: Operation[] = [
  {
    operationId: "getAllProjects",
    method: "get",
    route: "/users/:userId/projects",
    path: "/users/{userId}/projects",
    summary: "List a user's projects",
    description: `Returns the projects of one user that you may see, each with its visitors, page visits, sessions and net verified revenue for the date range. ${RULES} Asking about your own ID lists all your projects. An admin asking about someone else gets that person's shared projects. Anyone else, and any ID that matches no account, gets an empty list.`,
    parameters: ["userId", "from", "to"],
    response: ProjectListSchema,
    errors: ["invalid_request", "unauthenticated", "rate_limited"],
    example: {
      path: `/users/${encodeURIComponent(PARAMETERS.userId.example)}/projects`,
      query: "?from=2026-12-01&to=2026-12-10",
      body: {
        user: { id: PARAMETERS.userId.example },
        range: EXAMPLE_RANGE,
        projects: [
          {
            ...EXAMPLE_PROJECT,
            totals: EXAMPLE_TOTALS,
            revenue: {
              connected: true,
              netUsd: 12500,
              payments: 7,
              lastSyncedAt: "2026-12-10T09:00:00.000Z",
            },
          },
        ],
      },
    },
  },
  {
    operationId: "getProjectById",
    method: "get",
    route: "/users/:userId/projects/:projectId",
    path: "/users/{userId}/projects/{projectId}",
    summary: "Get one project and its reports",
    description: `Returns one project and its reports for the date range. ${RULES} In every other case the answer is the same 404 as for a project that does not exist: a wrong ID, a project you may not see, and a project that belongs to a different user than the one in the address all look alike. The figures are the ones the dashboard shows.`,
    parameters: ["userId", "projectId", "from", "to", "include"],
    response: ProjectDetailSchema,
    errors: ["invalid_request", "unauthenticated", "not_found", "rate_limited"],
    example: {
      path: `/users/${encodeURIComponent(PARAMETERS.userId.example)}/projects/${PARAMETERS.projectId.example}`,
      query: "?from=2026-12-01&to=2026-12-10&include=overview,lifespan",
      body: {
        project: { ...EXAMPLE_PROJECT, owner: { id: PARAMETERS.userId.example, name: "Sam" } },
        range: EXAMPLE_RANGE,
        reports: {
          overview: EXAMPLE_TOTALS,
          lifespan: {
            visitors: 412,
            returning: 131,
            returningShare: 0.318,
            avgLifespanDays: 9.4,
            medianLifespanDays: 6,
          },
        },
      },
    },
  },
];

export const ERROR_TEXT: Record<ErrorCode, string> = {
  invalid_request:
    "A date, date range or report name was not accepted. The message says what was wrong and what is accepted.",
  unauthenticated:
    "No personal access token was sent, or it is wrong or revoked. Project write keys and browser sessions are not accepted.",
  not_found:
    "There is no such project, you may not see it, or it does not belong to the user in the address. These are deliberately indistinguishable.",
  method_not_allowed: "The API is read-only: only GET is accepted.",
  rate_limited:
    "This token has sent too many requests. The Retry-After header says how many seconds to wait.",
};

/** Single quotes: a Hack Club Auth ID contains "!", which a shell expands inside double quotes. */
export const curlFor = (baseUrl: string, op: Operation) =>
  `curl '${baseUrl}${API_BASE}${op.example.path}${op.example.query}' \\\n  -H 'Authorization: Bearer pat_your_token'`;

/** The OpenAPI 3.1 description, built once from the same schemas the routes use. */
export function buildOpenApi(baseUrl: string, rateLimitPerMinute: number) {
  const errorResponse = (code: ErrorCode) => ({
    description: ERROR_TEXT[code],
    ...(code === "rate_limited"
      ? {
          headers: {
            "Retry-After": {
              description: "Seconds to wait before the next request.",
              schema: { type: "integer" },
            },
          },
        }
      : {}),
    content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
  });
  return {
    openapi: "3.1.0",
    info: {
      title: "Hack a Track API",
      version: "1.0.0",
      description: `Read a user's projects and their analytics. Read-only. Every request needs a personal access token, created under Tokens & MCP, sent as a Bearer token. ${RULES} Each token may send ${rateLimitPerMinute} requests a minute. Responses never contain write keys, email addresses, Slack IDs or tokens.`,
    },
    servers: [{ url: `${baseUrl}${API_BASE}` }],
    security: [{ token: [] }],
    paths: Object.fromEntries(
      OPERATIONS.map((op) => [
        op.path,
        {
          [op.method]: {
            operationId: op.operationId,
            summary: op.summary,
            description: op.description,
            parameters: op.parameters.map((name) => ({ name, ...PARAMETERS[name] })),
            responses: {
              "200": {
                description: "Success.",
                content: {
                  "application/json": { schema: jsonSchema(op.response), example: op.example.body },
                },
              },
              ...Object.fromEntries(
                op.errors.map((code) => [String(ERROR_CODES[code]), errorResponse(code)]),
              ),
            },
            "x-codeSamples": [{ lang: "Shell", label: "curl", source: curlFor(baseUrl, op) }],
          },
        },
      ]),
    ),
    components: {
      securitySchemes: {
        token: {
          type: "http",
          scheme: "bearer",
          description: "A personal access token (pat_...), created under Tokens & MCP.",
        },
      },
      schemas: { Error: jsonSchema(ErrorSchema) },
    },
    "x-reports": REPORT_SECTIONS,
  };
}

export type OpenApiDocument = ReturnType<typeof buildOpenApi>;
