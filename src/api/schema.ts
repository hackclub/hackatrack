import { z } from "zod";
import { BREAKDOWN_DIMENSIONS, REPORT_SECTIONS, type ReportSection } from "../report-loader.ts";

/**
 * The shapes the API accepts and returns. Routes validate with these, and the OpenAPI
 * document and the documentation page are generated from them, so the three cannot drift.
 * Objects are strict: a field a route returns but a schema does not name fails the tests.
 */

const count = (what: string) => z.number().int().min(0).describe(what);
const share = (what: string) => z.number().min(0).max(1).nullable().describe(what);
const day = (what: string) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .describe(what);

export const RangeSchema = z.strictObject({
  from: day("First day covered, UTC, inclusive."),
  to: day("Last day covered, UTC, inclusive."),
});

export const TotalsSchema = z.strictObject({
  visitors: count("Unique visitors in the range."),
  pageviews: count("Page visits in the range."),
  sessions: count("Sessions in the range. A session ends after 30 minutes without activity."),
});

const place = {
  visitors: count("Unique visitors seen in this place."),
  pageviews: count("Page visits from this place."),
};
const kind = z
  .enum(["named", "other", "unknown"])
  .describe(
    '"named" is a real place. "other" groups places too small to name. "unknown" means the events carry no such detail.',
  );

const CitySchema = z.strictObject({
  kind,
  id: z.number().int().nullable().describe("GeoNames ID. Null unless the kind is named."),
  name: z.string(),
  ...place,
  lat: z.number().nullable().describe("The city's latitude, to one decimal place."),
  lon: z.number().nullable().describe("The city's longitude, to one decimal place."),
});
const RegionSchema = z.strictObject({
  kind,
  code: z
    .string()
    .nullable()
    .describe('Region code such as "US-CA". Null unless the kind is named.'),
  name: z.string(),
  ...place,
  cities: z.array(CitySchema),
});
const CountrySchema = z.strictObject({
  kind: z.enum(["named", "unknown"]),
  code: z.string().nullable().describe("Two-letter country code. Null when unknown."),
  name: z.string(),
  ...place,
  regions: z.array(RegionSchema),
});

const BreakdownSchema = z
  .array(
    z.strictObject({
      value: z.string(),
      visitors: count("Unique visitors."),
      pageviews: count("Page visits."),
    }),
  )
  .describe("The ten values with the most visitors.");

const usd = (text: string) => z.number().int().describe(`${text} In US cents.`);

const SaleTotalSchema = z.strictObject({
  currency: z.string().describe("Three-letter currency code."),
  sales: count("Sales reported."),
  total: count("Their sum in the currency's smallest unit: cents for USD, whole yen for JPY."),
});

/** One schema per report section. Adding a section to the loader without one fails to compile. */
export const REPORT_SCHEMAS = {
  overview: TotalsSchema.describe("Unique visitors, page visits and sessions."),
  timeseries: z
    .array(
      z.strictObject({
        day: day("UTC day."),
        visitors: count("Unique visitors that day."),
        pageviews: count("Page visits that day."),
      }),
    )
    .describe("One entry per UTC day in the range."),
  breakdowns: z
    .strictObject(
      Object.fromEntries(BREAKDOWN_DIMENSIONS.map((d) => [d, BreakdownSchema])) as Record<
        (typeof BREAKDOWN_DIMENSIONS)[number],
        typeof BreakdownSchema
      >,
    )
    .describe(
      `Visitors and page visits grouped by ${BREAKDOWN_DIMENSIONS.join(", ")}. Countries are in the geography report.`,
    ),
  customEvents: z
    .array(
      z.strictObject({
        name: z.string(),
        occurrences: count("Times the event was sent."),
        visitors: count("Unique visitors who sent it."),
      }),
    )
    .describe("Each custom event sent in the range."),
  retention: z
    .array(
      z.strictObject({
        week: day("Monday (UTC) of the week these visitors were first seen."),
        size: count("Visitors first seen that week."),
        returned: z
          .array(z.number().min(0).max(1).nullable())
          .describe(
            "Share of the cohort seen again one week later, two weeks later, and so on. Null for a week that has not started.",
          ),
      }),
    )
    .describe("Weekly cohorts by first-seen week."),
  engagement: z
    .strictObject({
      sessions: count("Sessions in the range."),
      pagesPerSession: z.number().nullable().describe("Average page visits per session."),
      avgSessionSeconds: z
        .number()
        .nullable()
        .describe("Average time between a session's first and last event."),
      singlePageRate: share("Share of sessions with exactly one page visit."),
      avgTimeOnSiteSeconds: z
        .number()
        .nullable()
        .describe(
          "Average time pages were on screen per session, over the sessions that reported it.",
        ),
      medianTimeOnSiteSeconds: z.number().nullable().describe("Median of the same."),
      measuredShare: share("Share of sessions that reported time on screen."),
      estimated: z
        .boolean()
        .describe(
          "True when no session reported time on screen. The two time-on-site figures are then first-to-last-event times.",
        ),
    })
    .describe("Sessions and time on site."),
  geography: z
    .array(CountrySchema)
    .describe(
      "Countries with their regions and cities, most visitors first. A region or city with too few visitors is never named.",
    ),
  lifespan: z
    .strictObject({
      visitors: count("Visitors with an event in the range."),
      returning: count("Of those, visitors seen on more than one day."),
      returningShare: share("returning divided by visitors."),
      avgLifespanDays: z
        .number()
        .nullable()
        .describe("Average days between first and last visit, over returning visitors."),
      medianLifespanDays: z.number().nullable().describe("Median of the same."),
    })
    .describe("How long visitors keep coming back."),
  revenue: z
    .strictObject({
      verified: z
        .strictObject({
          connected: z
            .boolean()
            .describe("Whether a Stripe account is connected. Every figure is zero when not."),
          lastSyncedAt: z
            .string()
            .nullable()
            .describe("When the figures were last read from Stripe, as an ISO 8601 timestamp."),
          payments: count("Successful payments in the range."),
          unconverted: count(
            "Of those, payments in a currency with no known exchange rate. They are in no dollar figure.",
          ),
          grossUsd: usd("Amount paid."),
          refundedUsd: usd("Amount refunded."),
          disputedUsd: usd("Amount withdrawn for disputes that have not been won."),
          netUsd: usd("grossUsd minus refundedUsd minus disputedUsd."),
          days: z
            .array(
              z.strictObject({
                day: day("UTC day."),
                payments: count("Payments that day."),
                netUsd: usd("Net revenue that day."),
              }),
            )
            .describe("One entry per UTC day that had a payment."),
        })
        .describe(
          "Revenue read from Stripe by Hack a Track with the owner's read-only key, in US cents at the exchange rate on the day of each payment. It cannot be typed in by the project.",
        ),
      reported: z
        .strictObject({
          totals: z
            .array(SaleTotalSchema)
            .describe("One entry per currency. Different currencies are never added together."),
          days: z
            .array(SaleTotalSchema.extend({ day: day("UTC day.") }))
            .describe("One entry per UTC day and currency that had a sale."),
        })
        .describe(
          "Sales the project reported about itself. Not verified: anyone holding the project's public write key can send one.",
        ),
    })
    .describe("What the project earns."),
} satisfies Record<ReportSection, z.ZodType>;

const createdAt = z.string().describe("When the project was created, as an ISO 8601 timestamp.");
const projectId = z.string().describe("The project's ID.");
const shared = z.boolean().describe("Whether the project is shared with the Hack Club team.");

export const ProjectListSchema = z.strictObject({
  user: z.strictObject({ id: z.string().describe("The user ID that was asked about.") }),
  range: RangeSchema,
  projects: z.array(
    z.strictObject({
      id: projectId,
      name: z.string(),
      shared,
      createdAt,
      totals: TotalsSchema,
      revenue: z
        .strictObject({
          connected: z
            .boolean()
            .describe("Whether a Stripe account is connected. The figures are zero when not."),
          netUsd: usd("Net revenue verified by Stripe: paid, minus refunds and disputes."),
          payments: count("Successful payments in the range."),
          lastSyncedAt: z
            .string()
            .nullable()
            .describe("When the figures were last read from Stripe, as an ISO 8601 timestamp."),
        })
        .describe(
          "Verified revenue for the range, read from Stripe by Hack a Track. Sales the project reported about itself are not included; getProjectById has both.",
        ),
    }),
  ),
});

export const ProjectDetailSchema = z.strictObject({
  project: z.strictObject({
    id: projectId,
    name: z.string(),
    shared,
    createdAt,
    owner: z.strictObject({
      id: z.string().describe("The owner's Hack Club Auth ID."),
      name: z.string().describe("The owner's display name."),
    }),
  }),
  range: RangeSchema,
  reports: z
    .strictObject(REPORT_SCHEMAS)
    .partial()
    .describe("The reports that were asked for, keyed by name."),
});

export const ERROR_CODES = {
  invalid_request: 400,
  unauthenticated: 401,
  not_found: 404,
  method_not_allowed: 405,
  rate_limited: 429,
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

export const ErrorSchema = z.strictObject({
  error: z.strictObject({
    code: z.enum(Object.keys(ERROR_CODES) as [ErrorCode, ...ErrorCode[]]),
    message: z.string().describe("What was wrong, and what is accepted."),
  }),
});

/** Query parameters, as text. The routes parse them with the same rules the dashboard uses. */
export const PARAMETERS = {
  userId: {
    in: "path",
    required: true,
    description:
      "The Hack Club Auth ID of the user whose projects are being asked about, URL-encoded. It says whose projects to look at. It never decides who the caller is: that comes from the token.",
    schema: { type: "string" },
    example: "ident!abc123",
  },
  projectId: {
    in: "path",
    required: true,
    description: "The project's ID, as shown in its dashboard address.",
    schema: { type: "string", format: "uuid" },
    example: "0b9f1c9e-6f0e-4c3a-9a43-2f6f1f1d7a10",
  },
  from: {
    in: "query",
    required: false,
    description: "First day, UTC, as YYYY-MM-DD. Give both from and to, or neither.",
    schema: { type: "string", format: "date" },
    example: "2026-12-01",
  },
  to: {
    in: "query",
    required: false,
    description:
      "Last day, UTC, inclusive, as YYYY-MM-DD. Without dates the range is the last 30 days.",
    schema: { type: "string", format: "date" },
    example: "2026-12-10",
  },
  include: {
    in: "query",
    required: false,
    description: `Comma-separated names of the reports to return. Without it, all are returned. Accepted: ${REPORT_SECTIONS.join(", ")}.`,
    schema: { type: "string" },
    example: "overview,timeseries",
  },
} as const;
