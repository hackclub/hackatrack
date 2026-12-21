import type { Sql } from "../src/db.ts";
import { createStripeReader, type StripeCharge } from "../src/stripe/client.ts";
import { StripeService } from "../src/stripe/service.ts";

export const SECRET = Buffer.alloc(32, 7);
export const KEY_A = "rk_live_AAAAaaaa1111aaaa";
export const KEY_A2 = "rk_live_AAAAaaaa2222aaaa";
export const KEY_B = "rk_live_BBBBbbbb3333bbbb";

const DAY_S = 86_400;
export const daysAgo = (days: number) => Math.floor(Date.now() / 1000) - Math.round(days * DAY_S);

/** A charge as Stripe returns it, customer details included, so tests can prove they are dropped. */
export function charge(
  id: string,
  over: Partial<StripeCharge> & { daysAgo?: number } = {},
): StripeCharge & Record<string, unknown> {
  const { daysAgo: age = 1, ...rest } = over;
  return {
    id,
    object: "charge",
    amount: 10_000,
    amount_captured: rest.amount ?? 10_000,
    amount_refunded: 0,
    currency: "usd",
    created: daysAgo(age),
    livemode: true,
    status: "succeeded",
    paid: true,
    captured: true,
    description: "Secret plan for Grace",
    receipt_email: "grace@customer.test",
    billing_details: { name: "Grace Hopper", email: "grace@customer.test" },
    payment_method_details: { card: { last4: "4242", fingerprint: "FINGERPRINTxyz" } },
    ...rest,
  };
}

type Dispute = { id: string; charge: string; amount: number; status: string; created: number };
type Account = { id: string; charges: StripeCharge[]; disputes: Dispute[] };
type Permissions = { charges: boolean; disputes: boolean; account: boolean; write: boolean };

/** Stands in for api.stripe.com: accounts, the keys that read them, and what each key may read. */
export class FakeStripe {
  accounts = new Map<string, Account>();
  keys = new Map<string, { account: string; may: Permissions }>();
  /** Every request received, as method, path and the key that made it. */
  requests: { method: string; path: string; key: string }[] = [];
  /** When set, every request fails as if Stripe were unreachable or erroring. */
  down: false | "network" | 500 | 429 = false;

  account(id: string, ...keys: string[]): Account {
    const account: Account = { id, charges: [], disputes: [] };
    this.accounts.set(id, account);
    for (const key of keys) this.grant(key, id);
    return account;
  }

  grant(key: string, account: string, may: Partial<Permissions> = {}) {
    this.keys.set(key, {
      account,
      may: { charges: true, disputes: true, account: true, write: false, ...may },
    });
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const key = String(new Headers(init?.headers).get("authorization")).replace(/^Bearer /, "");
    const method = init?.method ?? "GET";
    const path = url.pathname.replace(/^\/v1/, "");
    this.requests.push({ method, path, key });
    if (this.down === "network") throw new TypeError(`fetch failed for ${url} with ${key}`);
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (this.down) return reply(this.down, { error: { message: `trouble with ${key}` } });
    if (url.host !== "api.stripe.com") return reply(400, {});
    const grant = this.keys.get(key);
    if (!grant) return reply(401, { error: { message: `Invalid API Key provided: ${key}` } });
    const account = this.accounts.get(grant.account)!;
    const denied = () =>
      reply(403, { error: { message: `${key} lacks the required permissions` } });

    if (method === "POST" && path === "/charges") {
      // As Stripe does: the permission is checked before the request itself.
      if (!grant.may.write) return denied();
      if (init?.body) {
        account.charges.push({ id: "ch_created_by_mistake" } as StripeCharge);
        return reply(200, { id: "ch_created_by_mistake" });
      }
      return reply(400, { error: { code: "parameter_missing", message: "Missing amount" } });
    }
    if (method !== "GET") return reply(400, {});

    if (path === "/account") {
      return grant.may.account
        ? reply(200, { id: account.id, email: "owner@shop.test" })
        : denied();
    }
    const one = /^\/charges\/(.+)$/.exec(path);
    if (one) {
      if (!grant.may.charges) return denied();
      const found = account.charges.find((c) => c.id === one[1]);
      return found ? reply(200, found) : reply(404, { error: { message: "No such charge" } });
    }
    if (path === "/charges" || path === "/disputes") {
      const kind = path === "/charges" ? "charges" : "disputes";
      if (!grant.may[kind]) return denied();
      const since = Number(url.searchParams.get("created[gte]") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 10);
      const after = url.searchParams.get("starting_after");
      const all = [...account[kind]]
        .filter((x) => x.created >= since)
        .sort((a, b) => b.created - a.created);
      const start = after ? all.findIndex((x) => x.id === after) + 1 : 0;
      const data = all.slice(start, start + limit);
      return reply(200, { object: "list", data, has_more: start + limit < all.length });
    }
    return reply(404, {});
  };
}

/** A Stripe service reading from a fake Stripe, with no pause between requests. */
export function fakeStripeService(sql: Sql, allowTest = false) {
  const fake = new FakeStripe();
  const reader = createStripeReader(fake.fetch, 0);
  return { fake, reader, stripe: new StripeService(sql, reader, SECRET, allowTest) };
}
