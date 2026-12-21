const API = "https://api.stripe.com/v1";
const PAGE_SIZE = 100;
/** A stop for accounts far larger than this service is meant for: 50,000 payments in one window. */
const MAX_PAGES = 500;

/**
 * Why a read failed. `key_rejected`: Stripe no longer accepts the key. `not_permitted`:
 * the key works but may not read this. `temporary`: worth trying again later.
 */
export type StripeFailure = "key_rejected" | "not_permitted" | "temporary";

/** Carries only the kind of failure and a status. Never the key, the request or Stripe's reply. */
export class StripeError extends Error {
  constructor(
    readonly kind: StripeFailure,
    readonly status: number | null,
  ) {
    super(`Stripe request failed (${kind}${status ? `, status ${status}` : ""})`);
  }
}

/** The fields of a Stripe charge this service looks at. Everything else is ignored. */
export type StripeCharge = {
  id: string;
  amount: number;
  amount_captured?: number;
  amount_refunded: number;
  currency: string;
  created: number;
  livemode: boolean;
  status: string;
  paid: boolean;
  captured: boolean;
};

/** The fields of a Stripe dispute this service looks at. */
export type StripeDispute = {
  id: string;
  amount: number;
  /** The disputed charge's ID, or the charge itself when Stripe expands it. */
  charge: string | { id: string };
  status: string;
  created: number;
};

export type StripeReader = {
  /** Charges created at or after `since`, newest first. Without `since`, the newest page only. */
  listCharges(key: string, since?: Date): Promise<StripeCharge[]>;
  listDisputes(key: string, since: Date): Promise<StripeDispute[]>;
  /** The key's own account ID, or null when the key is not permitted to read it. */
  accountId(key: string): Promise<string | null>;
  /** Whether this key can read the given charge, which it can only if it is the same account's. */
  hasCharge(key: string, chargeId: string): Promise<boolean>;
  /**
   * Whether this key is allowed to create charges. Asked by sending Stripe a request to
   * create one with nothing in it, which can never create anything: Stripe refuses a key
   * without the permission before it looks at the request (403), and refuses the empty
   * request itself otherwise (400). Checked against Stripe on 2026-12-18.
   */
  canCreateCharges(key: string): Promise<boolean>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Reads from Stripe over plain HTTPS with a member's restricted key. Every request is a
 * GET, except the one empty request `canCreateCharges` sends when a key is first supplied.
 * `pauseMs` spaces requests out so a sync stays far below Stripe's limits.
 */
export function createStripeReader(
  fetchImpl: typeof fetch = fetch,
  pauseMs = 150,
  timeoutMs = 15_000,
): StripeReader {
  let last = 0;

  async function send(key: string, url: string, method: "GET" | "POST"): Promise<Response> {
    const wait = last + pauseMs - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    try {
      return await fetchImpl(url, {
        method,
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // The cause is dropped on purpose: a fetch error can describe the request it was for.
      throw new StripeError("temporary", null);
    }
  }

  async function get(key: string, path: string, query: Record<string, string> = {}) {
    const res = await send(key, `${API}${path}?${new URLSearchParams(query)}`, "GET");
    if (res.ok) return (await res.json()) as unknown;
    // The body is discarded unread, so nothing Stripe says can reach a log.
    await res.body?.cancel().catch(() => {});
    if (res.status === 401) throw new StripeError("key_rejected", 401);
    if (res.status === 403) throw new StripeError("not_permitted", 403);
    if (res.status === 404) throw new StripeError("not_permitted", 404);
    throw new StripeError("temporary", res.status);
  }

  async function list<T extends { id: string }>(
    key: string,
    path: string,
    since: Date | undefined,
  ): Promise<T[]> {
    const out: T[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const query: Record<string, string> = { limit: String(PAGE_SIZE) };
      if (since) query["created[gte]"] = String(Math.floor(since.getTime() / 1000));
      if (after) query.starting_after = after;
      const body = (await get(key, path, query)) as { data?: T[]; has_more?: boolean };
      const data = body.data ?? [];
      out.push(...data);
      if (!since || !body.has_more || data.length === 0) break;
      after = data[data.length - 1]!.id;
    }
    return out;
  }

  return {
    listCharges: (key, since) => list<StripeCharge>(key, "/charges", since),
    listDisputes: (key, since) => list<StripeDispute>(key, "/disputes", since),
    async accountId(key) {
      try {
        const account = (await get(key, "/account")) as { id?: unknown };
        return typeof account.id === "string" ? account.id : null;
      } catch (err) {
        if (err instanceof StripeError && err.kind === "not_permitted") return null;
        throw err;
      }
    },
    async canCreateCharges(key) {
      // No body at all: without an amount and a currency Stripe cannot create a charge.
      const res = await send(key, `${API}/charges`, "POST");
      await res.body?.cancel().catch(() => {});
      if (res.status === 403) return false;
      if (res.status === 400) return true;
      if (res.status === 401) throw new StripeError("key_rejected", 401);
      // Anything else, a success included, is not an answer to rely on.
      throw new StripeError("temporary", res.status);
    },
    async hasCharge(key, chargeId) {
      try {
        await get(key, `/charges/${encodeURIComponent(chargeId)}`);
        return true;
      } catch (err) {
        if (err instanceof StripeError && err.status === 404) return false;
        throw err;
      }
    },
  };
}
