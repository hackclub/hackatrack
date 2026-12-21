import type { Sql } from "./db.ts";
import type { VisibleProject } from "./projects.ts";
import type { Range } from "./reports.ts";

/** ISO 4217 codes this runtime knows. A sale in any other currency is refused. */
const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
export const isCurrency = (code: string) => CURRENCIES.has(code);

/** The largest amount accepted for one sale, in the smallest unit: far above any real sale, well inside exact integers. */
export const MAX_SALE_AMOUNT = 1_000_000_000_000;

/** How many decimal places a currency's smallest unit is: 2 for USD, 0 for JPY, 3 for KWD. */
export function currencyDecimals(currency: string): number {
  try {
    return (
      new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** An amount in a currency's smallest unit as text, e.g. 1999 USD as "$19.99". */
export function formatMoney(amount: number, currency: string): string {
  const decimals = currencyDecimals(currency);
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(
      amount / 10 ** decimals,
    );
  } catch {
    return `${(amount / 10 ** decimals).toFixed(decimals)} ${currency}`;
  }
}

export type ReportedSalesTotal = {
  currency: string;
  /** How many sales were reported. */
  sales: number;
  /** Their sum, in the currency's smallest unit. */
  total: number;
};

export type ReportedSales = {
  /** One entry per currency. Amounts in different currencies are never added together. */
  totals: ReportedSalesTotal[];
  /** One entry per UTC day and currency that had a sale. */
  days: (ReportedSalesTotal & { day: string })[];
};

/**
 * Sales the project reported about itself in the range. Not verified by anyone:
 * whoever holds the project's public write key can send one.
 */
export async function getReportedSales(
  sql: Sql,
  project: VisibleProject,
  range: Range,
): Promise<ReportedSales> {
  const rows = await sql<{ day: string | null; currency: string; sales: number; total: number }[]>`
    select to_char(date_trunc('day', ts, 'UTC'), 'YYYY-MM-DD') as day, currency,
           count(*)::int as sales, sum(amount)::float8 as total
    from reported_sales
    where project_id = ${project.id} and ts >= ${range.from} and ts < ${range.to}
    group by grouping sets ((currency), (1, currency))
    order by 1 nulls first, sales desc, currency`;
  return {
    totals: rows
      .filter((r) => r.day === null)
      .map(({ currency, sales, total }) => ({ currency, sales, total })),
    days: rows
      .filter((r): r is typeof r & { day: string } => r.day !== null)
      .map(({ day, currency, sales, total }) => ({ day, currency, sales, total })),
  };
}

/** Verified amounts are in US cents, converted at the rate on the day of each payment. */
export type VerifiedRevenue = {
  /** Whether the project has a Stripe account connected. Every figure is zero when not. */
  connected: boolean;
  /** When the figures were last read from Stripe, as an ISO 8601 timestamp. */
  lastSyncedAt: string | null;
  /** Successful payments in the range, converted or not. */
  payments: number;
  /** Of those, payments in a currency with no known rate. They are in no dollar figure. */
  unconverted: number;
  grossUsd: number;
  refundedUsd: number;
  /** Withdrawn for disputes that have not been won. */
  disputedUsd: number;
  /** Gross minus refunded minus disputed. */
  netUsd: number;
  /** One entry per UTC day that had a payment. */
  days: { day: string; payments: number; netUsd: number }[];
};

/** An amount in a currency's smallest unit, already multiplied by its dollar rate, as US cents. */
export const toUsdCents = (minorTimesRate: number, currency: string) =>
  (minorTimesRate / 10 ** currencyDecimals(currency)) * 100;

/**
 * What Stripe says the project took in the range, net of refunds and disputes. Read by
 * Hack a Track from Stripe with the owner's read-only key; nothing here is self-reported.
 */
export async function getVerifiedRevenue(
  sql: Sql,
  project: VisibleProject,
  range: Range,
): Promise<VerifiedRevenue> {
  const [conn] = await sql<{ lastSyncedAt: Date | null }[]>`
    select last_synced_at as "lastSyncedAt" from stripe_connections
    where project_id = ${project.id}`;
  const rows = await sql<
    {
      day: string;
      currency: string;
      payments: number;
      unconverted: number;
      gross: number;
      refunded: number;
      disputed: number;
    }[]
  >`
    with p as (
      select created_at, currency, usd_rate, amount,
             least(amount_refunded, amount) as refunded,
             least(amount_disputed, amount - least(amount_refunded, amount)) as disputed
      from stripe_payments
      where project_id = ${project.id} and created_at >= ${range.from} and created_at < ${range.to}
    )
    select to_char(date_trunc('day', created_at, 'UTC'), 'YYYY-MM-DD') as day, currency,
           count(*)::int as payments,
           count(*) filter (where usd_rate is null)::int as unconverted,
           coalesce(sum(amount * usd_rate), 0)::float8 as gross,
           coalesce(sum(refunded * usd_rate), 0)::float8 as refunded,
           coalesce(sum(disputed * usd_rate), 0)::float8 as disputed
    from p group by 1, 2 order by 1, 2`;

  const total = { payments: 0, unconverted: 0, gross: 0, refunded: 0, disputed: 0 };
  const days = new Map<string, { payments: number; net: number }>();
  for (const r of rows) {
    const gross = toUsdCents(r.gross, r.currency);
    const refunded = toUsdCents(r.refunded, r.currency);
    const disputed = toUsdCents(r.disputed, r.currency);
    total.payments += r.payments;
    total.unconverted += r.unconverted;
    total.gross += gross;
    total.refunded += refunded;
    total.disputed += disputed;
    const day = days.get(r.day) ?? { payments: 0, net: 0 };
    day.payments += r.payments;
    day.net += gross - refunded - disputed;
    days.set(r.day, day);
  }
  const grossUsd = Math.round(total.gross);
  const refundedUsd = Math.round(total.refunded);
  const disputedUsd = Math.round(total.disputed);
  return {
    connected: !!conn,
    lastSyncedAt: conn?.lastSyncedAt?.toISOString() ?? null,
    payments: total.payments,
    unconverted: total.unconverted,
    grossUsd,
    refundedUsd,
    disputedUsd,
    netUsd: grossUsd - refundedUsd - disputedUsd,
    days: [...days].map(([day, d]) => ({ day, payments: d.payments, netUsd: Math.round(d.net) })),
  };
}

export type Revenue = {
  /** Read from Stripe by Hack a Track. */
  verified: VerifiedRevenue;
  /** Self-reported by the project and not verified. */
  reported: ReportedSales;
};

export async function getRevenue(
  sql: Sql,
  project: VisibleProject,
  range: Range,
): Promise<Revenue> {
  const [verified, reported] = await Promise.all([
    getVerifiedRevenue(sql, project, range),
    getReportedSales(sql, project, range),
  ]);
  return { verified, reported };
}

/**
 * Removes reported sales older than the retention period, with the same cutoff as
 * events: the start of the month that many months back. Returns how many went.
 */
export async function deleteExpiredSales(
  sql: Sql,
  retentionMonths: number,
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - retentionMonths, 1));
  const rows = await sql`delete from reported_sales where ts < ${cutoff} returning 1`;
  return rows.length;
}
