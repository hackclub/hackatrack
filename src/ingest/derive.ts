import ct from "countries-and-timezones";
import type { Context } from "hono";
import maxmind, { type CountryResponse, type Reader } from "maxmind";

// --- client IP ------------------------------------------------------------------

/**
 * The sender's address: the socket peer, or, only when a trusted reverse proxy is
 * configured, the last X-Forwarded-For entry (the one that proxy appended; earlier
 * entries are supplied by the client and can be forged).
 */
export function clientIp(c: Context, trustedProxy: boolean): string {
  if (trustedProxy) {
    const last = c.req.header("x-forwarded-for")?.split(",").pop()?.trim();
    if (last) return last;
  }
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return env?.incoming?.socket?.remoteAddress ?? "unknown";
}

// --- country --------------------------------------------------------------------

export interface Geo {
  /** ISO 3166-1 alpha-2 country code, or null when neither input resolves. */
  country(ip: string, timezone: string | undefined): string | null;
}

export function countryFromTimezone(timezone: string | undefined): string | null {
  if (!timezone) return null;
  return ct.getCountryForTimezone(timezone)?.id ?? null;
}

export function createGeo(lookupIp: (ip: string) => string | null): Geo {
  return {
    country(ip, timezone) {
      let fromIp: string | null = null;
      try {
        fromIp = lookupIp(ip);
      } catch {
        // malformed address: fall through to the timezone
      }
      return fromIp ?? countryFromTimezone(timezone);
    },
  };
}

/** Opens the GeoLite2 country database if configured; without it only timezones are used. */
export async function openGeo(dbPath: string | undefined): Promise<Geo> {
  if (!dbPath) {
    console.warn("GEOIP_DB_PATH is not set: countries will come from browser timezones only.");
    return createGeo(() => null);
  }
  let reader: Reader<CountryResponse>;
  try {
    reader = await maxmind.open<CountryResponse>(dbPath);
  } catch (err) {
    console.warn(`Could not open GeoIP database at ${dbPath} (${err}). Using timezones only.`);
    return createGeo(() => null);
  }
  return createGeo((ip) =>
    maxmind.validate(ip) ? (reader.get(ip)?.country?.iso_code ?? null) : null,
  );
}

// --- user agent -----------------------------------------------------------------

export type Agent = { device: string | null; browser: string | null; os: string | null };

/** Coarse classification only. The user-agent string itself is never stored. */
export function parseUserAgent(ua: string | undefined): Agent {
  // Every browser identifies as "Mozilla/..."; anything else is an HTTP library or app,
  // which has no meaningful device or browser.
  if (!ua?.startsWith("Mozilla/")) return { device: null, browser: null, os: null };

  let os = "Other";
  if (/iPhone|iPad|iPod/.test(ua)) os = "iOS";
  else if (/Android/.test(ua)) os = "Android";
  else if (/Windows/.test(ua)) os = "Windows";
  else if (/CrOS/.test(ua)) os = "ChromeOS";
  else if (/Mac OS X|Macintosh/.test(ua)) os = "macOS";
  else if (/Linux|X11/.test(ua)) os = "Linux";

  let browser = "Other";
  if (/Edg(e|A|iOS)?\//.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/.test(ua)) browser = "Opera";
  else if (/SamsungBrowser\//.test(ua)) browser = "Samsung Internet";
  else if (/Firefox\/|FxiOS\//.test(ua)) browser = "Firefox";
  else if (/Chrome\/|CriOS\//.test(ua)) browser = "Chrome";
  else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = "Safari";

  let device = "Desktop";
  if (/iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) device = "Tablet";
  else if (/Mobi|iPhone|iPod|Android/.test(ua)) device = "Mobile";

  return { device, browser, os };
}

// --- traffic source -------------------------------------------------------------

const host = (url: string | undefined): string | null => {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
};

/**
 * The referring site's hostname, without path or query. Null means a direct visit;
 * navigation within the same site also yields null so it is not counted as a source.
 */
export function referrerHost(referrer: string | undefined, pageUrl: string | undefined) {
  const ref = host(referrer);
  if (!ref) return null;
  return ref === host(pageUrl) ? null : ref.replace(/^www\./, "");
}

export type PageInfo = {
  path: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
};

/** Path and UTM tags from a page URL. The query string is otherwise discarded. */
export function pageInfo(pageUrl: string | undefined): PageInfo {
  const empty = { path: null, utmSource: null, utmMedium: null, utmCampaign: null };
  if (!pageUrl) return empty;
  let u: URL;
  try {
    u = new URL(pageUrl);
  } catch {
    return empty;
  }
  const tag = (name: string) => u.searchParams.get(name)?.slice(0, 200) || null;
  return {
    path: u.pathname.slice(0, 2048),
    utmSource: tag("utm_source"),
    utmMedium: tag("utm_medium"),
    utmCampaign: tag("utm_campaign"),
  };
}
