import type postgres from "postgres";
import type { Sql } from "../db.ts";

/** The European Central Bank's reference rates for the last 90 days, one set per working day. */
export const ECB_RATES_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml";

export type FxRate = { day: string; currency: string; usdPerUnit: number };

/**
 * Reads the ECB's file, which gives units of each currency per euro, and returns
 * US dollars per unit of each currency. Days without a dollar rate are skipped.
 */
export function parseEcbRates(xml: string): FxRate[] {
  const out: FxRate[] = [];
  for (const [, day, inner] of xml.matchAll(
    /<Cube\s+time=["'](\d{4}-\d{2}-\d{2})["']\s*>(.*?)<\/Cube>/gs,
  )) {
    const perEuro = new Map<string, number>();
    for (const [, currency, rate] of inner!.matchAll(
      /currency=["']([A-Z]{3})["']\s+rate=["']([0-9.]+)["']/g,
    )) {
      const value = Number(rate);
      if (Number.isFinite(value) && value > 0) perEuro.set(currency!, value);
    }
    const usdPerEuro = perEuro.get("USD");
    if (!usdPerEuro) continue;
    out.push({ day: day!, currency: "EUR", usdPerUnit: usdPerEuro });
    for (const [currency, rate] of perEuro) {
      if (currency !== "USD") out.push({ day: day!, currency, usdPerUnit: usdPerEuro / rate });
    }
  }
  return out;
}

/** Stores rates. A day already stored is left as it is, so history never changes. */
export async function storeRates(sql: Sql, rates: FxRate[]): Promise<number> {
  if (!rates.length) return 0;
  const rows = await sql`
    insert into fx_rates ${sql(rates.map((r) => ({ day: r.day, currency: r.currency, usd_per_unit: r.usdPerUnit })))}
    on conflict do nothing returning 1`;
  return rows.length;
}

/**
 * The rate for a payment: the one for its day, or the most recent earlier day when that
 * day has none (weekends and holidays). US dollars need no rate.
 */
export const rateFor = (
  sql: Sql | postgres.TransactionSql,
  currency: postgres.Fragment,
  createdAt: postgres.Fragment,
) => sql`
  case when ${currency} = 'USD' then 1 else (
    select f.usd_per_unit from fx_rates f
    where f.currency = ${currency} and f.day <= (${createdAt} at time zone 'UTC')::date
    order by f.day desc limit 1) end`;

/** Gives a rate to stored payments that had none when they were read. Returns how many. */
export async function convertPending(sql: Sql): Promise<number> {
  const rows = await sql`
    update stripe_payments p
    set usd_rate = ${rateFor(sql, sql`p.currency`, sql`p.created_at`)}
    where p.usd_rate is null
      and ${rateFor(sql, sql`p.currency`, sql`p.created_at`)} is not null
    returning 1`;
  return rows.length;
}

/** The daily rates job: fetch, store, then convert whatever was waiting for a rate. */
export async function refreshRates(sql: Sql, fetchImpl: typeof fetch = fetch): Promise<number> {
  const res = await fetchImpl(ECB_RATES_URL, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`exchange rates unavailable (status ${res.status})`);
  const stored = await storeRates(sql, parseEcbRates(await res.text()));
  await convertPending(sql);
  return stored;
}
