import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigError, loadConfig } from "../src/config.ts";
import { createStripeReader, StripeError } from "../src/stripe/client.ts";
import { decryptKey, encryptKey } from "../src/stripe/crypto.ts";
import { convertPending, parseEcbRates, refreshRates, storeRates } from "../src/stripe/fx.ts";
import { deleteExpiredPayments, mapCharge, mapDisputes, SYNC_DAYS } from "../src/stripe/service.ts";
import { createProjectVia, makeApp, signIn, testConfig, useDb } from "./helpers.ts";
import {
  charge,
  daysAgo,
  FakeStripe,
  fakeStripeService,
  KEY_A,
  KEY_A2,
  KEY_B,
  SECRET,
} from "./stripe-stub.ts";

const sql = useDb();

afterEach(() => vi.restoreAllMocks());

async function setup() {
  const s = fakeStripeService(sql);
  const ctx = makeApp(sql, { stripe: s.stripe });
  const owner = await signIn(ctx.app, ctx.oidc, { sub: "owner", slackId: "U0OWNER01" });
  const projectId = await createProjectVia(owner, "shop");
  const otherId = await createProjectVia(owner, "other-shop");
  const acct = s.fake.account("acct_A", KEY_A, KEY_A2);
  const connect = (key: string, id = projectId, who = owner) =>
    who.post(`/projects/${id}/stripe/connect`, { key });
  const settings = async (id = projectId) => (await owner.get(`/projects/${id}/settings`)).text();
  const connections = () => sql`select * from stripe_connections order by connected_at`;
  const payments = () => sql`select * from stripe_payments order by charge_id`;
  /** Connects and waits for the first import to finish. */
  const connected = async (key = KEY_A, id = projectId) => {
    const res = await connect(key, id);
    await s.stripe.idle();
    return res;
  };
  return {
    ...ctx,
    ...s,
    owner,
    projectId,
    otherId,
    acct,
    connect,
    connected,
    settings,
    connections,
    payments,
  };
}

const errorIn = (html: string) =>
  /<div class="panel" id="stripe">.*?<p class="error">(.*?)<\/p>/s.exec(html)?.[1] ?? "";

describe("configuration", () => {
  const env = {
    DATABASE_URL: "postgres://x",
    BASE_URL: "http://localhost:3000",
    HCA_CLIENT_ID: "a",
    HCA_CLIENT_SECRET: "b",
    SUPERADMIN_SLACK_ID: "U1",
  };

  it("turns verified revenue off without the encryption key and reads a 32-byte one", () => {
    expect(loadConfig(env).stripeEncryptionKey).toBeUndefined();
    const key = SECRET.toString("base64");
    expect(loadConfig({ ...env, STRIPE_KEY_ENCRYPTION_KEY: key }).stripeEncryptionKey).toEqual(
      SECRET,
    );
  });

  it("fails startup on an encryption key that is not 32 bytes", () => {
    for (const bad of [
      Buffer.alloc(16).toString("base64"),
      "hunter2",
      Buffer.alloc(33).toString("base64"),
    ]) {
      expect(() => loadConfig({ ...env, STRIPE_KEY_ENCRYPTION_KEY: bad })).toThrow(
        /STRIPE_KEY_ENCRYPTION_KEY: must be 32 random bytes/,
      );
    }
  });

  it("refuses test keys in production", () => {
    expect(loadConfig({ ...env, STRIPE_ALLOW_TEST_KEYS: "true" }).stripeAllowTestKeys).toBe(true);
    expect(() =>
      loadConfig({ ...env, STRIPE_ALLOW_TEST_KEYS: "true", NODE_ENV: "production" }),
    ).toThrow(ConfigError);
    expect(loadConfig({ ...env, NODE_ENV: "production" }).stripeAllowTestKeys).toBe(false);
  });

  it("serves reported sales and no Stripe routes or section when unconfigured", async () => {
    const ctx = makeApp(sql);
    const owner = await signIn(ctx.app, ctx.oidc, { sub: "owner" });
    const id = await createProjectVia(owner, "shop");
    for (const action of ["connect", "disconnect", "sync"]) {
      expect((await owner.post(`/projects/${id}/stripe/${action}`, { key: KEY_A })).status).toBe(
        404,
      );
    }
    const html = await (await owner.get(`/projects/${id}/settings`)).text();
    expect(html).not.toContain('id="stripe"');
    const write_key = (await sql`select write_key from projects where id = ${id}`)[0]!.write_key;
    const sale = await ctx.app.request("/ingest", {
      method: "POST",
      body: JSON.stringify({ key: write_key, type: "sale", amount: 500, currency: "USD" }),
    });
    expect(sale.status).toBe(202);
  });
});

describe("stripe tables", () => {
  it("allow one connection per project, one project per account, and one project per payment", async () => {
    const t = await setup();
    const row = (project_id: string, stripe_account_id: string | null) => ({
      project_id,
      key_ciphertext: "x",
      key_last4: "1111",
      stripe_account_id,
    });
    await sql`insert into stripe_connections ${sql(row(t.projectId, "acct_1"))}`;
    await expect(
      sql`insert into stripe_connections ${sql(row(t.projectId, "acct_2"))}`,
    ).rejects.toThrow(/duplicate|unique/i);
    await expect(
      sql`insert into stripe_connections ${sql(row(t.otherId, "acct_1"))}`,
    ).rejects.toThrow(/duplicate|unique/i);
    // Accounts whose ID could not be read do not collide with each other.
    await sql`update stripe_connections set stripe_account_id = null`;
    await sql`insert into stripe_connections ${sql(row(t.otherId, null))}`;

    const pay = (project_id: string) => ({
      charge_id: "ch_1",
      project_id,
      created_at: new Date(),
      currency: "USD",
      amount: 100,
    });
    await sql`insert into stripe_payments ${sql(pay(t.projectId))}`;
    await expect(sql`insert into stripe_payments ${sql(pay(t.otherId))}`).rejects.toThrow(
      /duplicate|unique/i,
    );
  });
});

describe("key encryption", () => {
  const PROJECT = "11111111-1111-4111-8111-111111111111";

  it("round-trips, hides the key, and differs each time", () => {
    const a = encryptKey(SECRET, PROJECT, KEY_A);
    const b = encryptKey(SECRET, PROJECT, KEY_A);
    expect(decryptKey(SECRET, PROJECT, a)).toBe(KEY_A);
    expect(a).not.toBe(b);
    for (const stored of [a, b]) {
      expect(stored).not.toContain(KEY_A);
      expect(Buffer.from(stored.split(".")[2]!, "base64url").toString("latin1")).not.toContain(
        "rk_live",
      );
    }
  });

  it("does not decrypt for another project, after any change, or with another secret", () => {
    const stored = encryptKey(SECRET, PROJECT, KEY_A);
    expect(() => decryptKey(SECRET, PROJECT.replace(/1$/, "2"), stored)).toThrow();
    expect(() => decryptKey(Buffer.alloc(32, 8), PROJECT, stored)).toThrow();
    const parts = stored.split(".");
    for (const i of [1, 2, 3]) {
      const bytes = Buffer.from(parts[i]!, "base64url");
      bytes[0]! ^= 1;
      const altered = parts.map((p, j) => (j === i ? bytes.toString("base64url") : p)).join(".");
      expect(() => decryptKey(SECRET, PROJECT, altered), `part ${i}`).toThrow();
    }
    expect(() => decryptKey(SECRET, PROJECT, "nonsense")).toThrow(/known format/);
  });
});

describe("stripe reader", () => {
  const make = () => {
    const fake = new FakeStripe();
    const acct = fake.account("acct_A", KEY_A);
    return { fake, acct, reader: createStripeReader(fake.fetch, 0) };
  };

  it("follows pagination, and only asks for the window", async () => {
    const { fake, acct, reader } = make();
    for (let i = 0; i < 150; i++) acct.charges.push(charge(`ch_${i}`, { daysAgo: 1 + i / 100 }));
    acct.charges.push(charge("ch_old", { daysAgo: 40 }));
    const got = await reader.listCharges(KEY_A, new Date(Date.now() - 30 * 86_400_000));
    expect(got).toHaveLength(150);
    expect(new Set(got.map((c) => c.id)).size).toBe(150);
    expect(fake.requests.map((r) => r.path)).toEqual(["/charges", "/charges"]);
    // Without a window, only the newest page is read.
    fake.requests.length = 0;
    expect(await reader.listCharges(KEY_A)).toHaveLength(100);
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("reads the account ID when permitted and null when not", async () => {
    const { fake, reader } = make();
    expect(await reader.accountId(KEY_A)).toBe("acct_A");
    fake.grant(KEY_A, "acct_A", { account: false });
    expect(await reader.accountId(KEY_A)).toBeNull();
  });

  it("tells whether a charge belongs to the key's account", async () => {
    const { fake, acct, reader } = make();
    acct.charges.push(charge("ch_mine"));
    fake.account("acct_B", KEY_B);
    expect(await reader.hasCharge(KEY_A, "ch_mine")).toBe(true);
    expect(await reader.hasCharge(KEY_B, "ch_mine")).toBe(false);
  });

  it("tells a key that can create charges from one that cannot, with an empty request", async () => {
    const { fake, acct, reader } = make();
    expect(await reader.canCreateCharges(KEY_A)).toBe(false);
    fake.grant(KEY_A, "acct_A", { write: true });
    expect(await reader.canCreateCharges(KEY_A)).toBe(true);
    expect(acct.charges).toHaveLength(0);
    await expect(reader.canCreateCharges("rk_live_revoked")).rejects.toMatchObject({
      kind: "key_rejected",
    });
    // Anything but a clear yes or no is not taken as an answer.
    fake.down = 500;
    await expect(reader.canCreateCharges(KEY_A)).rejects.toMatchObject({ kind: "temporary" });
  });

  it("classifies failures, and never puts the key in an error or a log", async () => {
    const { fake, reader } = make();
    const logs = [vi.spyOn(console, "error"), vi.spyOn(console, "log"), vi.spyOn(console, "warn")];
    const failure = async (run: () => Promise<unknown>) => {
      const err = await run().then(
        () => null,
        (e) => e,
      );
      expect(err).toBeInstanceOf(StripeError);
      expect(JSON.stringify([err.message, err.stack, err.cause, { ...err }])).not.toMatch(
        /rk_live|Bearer/,
      );
      return [err.kind, err.status];
    };
    expect(await failure(() => reader.listCharges("rk_live_revoked"))).toEqual([
      "key_rejected",
      401,
    ]);
    fake.grant(KEY_A, "acct_A", { charges: false, disputes: false });
    expect(await failure(() => reader.listCharges(KEY_A))).toEqual(["not_permitted", 403]);
    expect(await failure(() => reader.listDisputes(KEY_A, new Date(0)))).toEqual([
      "not_permitted",
      403,
    ]);
    fake.down = 500;
    expect(await failure(() => reader.listCharges(KEY_A))).toEqual(["temporary", 500]);
    fake.down = 429;
    expect(await failure(() => reader.accountId(KEY_A))).toEqual(["temporary", 429]);
    fake.down = "network";
    expect(await failure(() => reader.listCharges(KEY_A))).toEqual(["temporary", null]);
    for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toMatch(/rk_live/);
  });
});

describe("connecting Stripe", () => {
  it("connects with a restricted live key, stores it encrypted, and imports", async () => {
    const t = await setup();
    t.acct.charges.push(
      charge("ch_1"),
      charge("ch_2", { daysAgo: 3 }),
      charge("ch_3", { daysAgo: 29 }),
    );
    t.acct.charges.push(charge("ch_old", { daysAgo: 31 }));
    const res = await t.connect(KEY_A);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/projects/${t.projectId}/settings#stripe`);
    await t.stripe.idle();

    const [conn] = await t.connections();
    expect(conn).toMatchObject({
      project_id: t.projectId,
      key_last4: "aaaa",
      stripe_account_id: "acct_A",
      sync_error: null,
    });
    expect(conn!.last_synced_at).not.toBeNull();
    expect(decryptKey(SECRET, t.projectId, conn!.key_ciphertext)).toBe(KEY_A);
    // Three earlier payments from the last 30 days appear; the older one does not.
    expect((await t.payments()).map((p) => p.charge_id)).toEqual(["ch_1", "ch_2", "ch_3"]);
    // Nothing anywhere in the database is the key.
    const dump = JSON.stringify(await sql`select row_to_json(c) from stripe_connections c`);
    expect(dump).not.toContain(KEY_A);
    expect(dump).not.toContain("rk_live");
    // One empty request asks whether the key can write; everything else only reads.
    const posts = t.fake.requests.filter((r) => r.method !== "GET");
    expect(posts).toEqual([{ method: "POST", path: "/charges", key: KEY_A }]);
    expect(t.fake.requests[0]).toEqual(posts[0]);
    // Refreshing never sends anything but reads.
    t.fake.requests.length = 0;
    await t.stripe.syncAll(SYNC_DAYS.daily);
    expect(t.fake.requests.length).toBeGreaterThan(0);
    expect(t.fake.requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("refuses a full secret key without sending it anywhere", async () => {
    const t = await setup();
    const res = await t.connect("sk_live_FULLsecretKEY0000");
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(errorIn(html)).toMatch(/full secret key.*not used or saved.*Delete it in Stripe/);
    expect(html).not.toContain("sk_live_FULL");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(t.fake.requests).toHaveLength(0);
    expect(await t.connections()).toHaveLength(0);
  });

  it("refuses a restricted key that is allowed to create charges, and creates nothing finding out", async () => {
    const t = await setup();
    t.fake.grant(KEY_A, "acct_A", { write: true });
    const res = await t.connect(KEY_A);
    expect(res.status).toBe(400);
    expect(errorIn(await res.text())).toMatch(
      /can do more than read.*not saved.*Delete it in Stripe/,
    );
    expect(await t.connections()).toHaveLength(0);
    expect(t.acct.charges).toHaveLength(0);
    // The same key with the permission taken away is accepted.
    t.fake.grant(KEY_A, "acct_A", { write: false });
    expect((await t.connect(KEY_A)).status).toBe(302);
    // A replacement key is held to the same rule.
    await t.stripe.idle();
    t.fake.grant(KEY_A2, "acct_A", { write: true });
    expect(errorIn(await (await t.connect(KEY_A2)).text())).toMatch(/can do more than read/);
    expect(await t.connections()).toMatchObject([{ key_last4: "aaaa" }]);
    expect(t.acct.charges).toHaveLength(0);
  });

  it("refuses test-mode keys, other keys, and nonsense without using them", async () => {
    const t = await setup();
    t.fake.grant("rk_test_TTTTtttt0000tttt", "acct_A");
    expect(errorIn(await (await t.connect("rk_test_TTTTtttt0000tttt")).text())).toMatch(
      /test-mode key/,
    );
    for (const bad of [
      "pk_live_abc",
      "",
      "hello",
      "rk_live_has spaces",
      `rk_live_${"x".repeat(300)}`,
    ]) {
      const res = await t.connect(bad);
      expect(res.status, bad).toBe(400);
      expect(errorIn(await res.text())).toMatch(/does not look like a restricted Stripe key/);
    }
    expect(t.fake.requests).toHaveLength(0);
    expect(await t.connections()).toHaveLength(0);
  });

  it("refuses a key Stripe rejects, one that cannot read payments, and saves nothing when Stripe is down", async () => {
    const t = await setup();
    expect(errorIn(await (await t.connect("rk_live_deletedKEY000000")).text())).toMatch(
      /Stripe did not accept that key/,
    );
    t.fake.grant(KEY_B, "acct_A", { charges: false });
    expect(errorIn(await (await t.connect(KEY_B)).text())).toMatch(/not allowed to read payments/);
    t.fake.grant(KEY_B, "acct_A", { disputes: false });
    expect(errorIn(await (await t.connect(KEY_B)).text())).toMatch(/not allowed to read payments/);
    t.fake.down = 500;
    const res = await t.connect(KEY_A);
    expect(res.status).toBe(400);
    expect(errorIn(await res.text())).toMatch(/could not be reached, so nothing was saved/);
    expect(await t.connections()).toHaveLength(0);
  });

  it("connects a key that may not read its account ID", async () => {
    const t = await setup();
    t.fake.grant(KEY_A, "acct_A", { account: false });
    t.acct.charges.push(charge("ch_1"));
    await t.connected();
    expect(await t.connections()).toMatchObject([{ stripe_account_id: null }]);
    expect(await t.payments()).toHaveLength(1);
  });

  it("refuses an account that is already connected to another project", async () => {
    const t = await setup();
    t.acct.charges.push(charge("ch_1"));
    await t.connected(KEY_A);
    // A second key for the same account, on a second project.
    const res = await t.connect(KEY_A2, t.otherId);
    expect(res.status).toBe(400);
    expect(errorIn(await res.text())).toMatch(/already connected to a project/);
    // Someone else's project fares no better.
    const eve = await signIn(t.app, t.oidc, { sub: "eve" });
    const eveId = await createProjectVia(eve, "eve-shop");
    expect((await t.connect(KEY_A2, eveId, eve)).status).toBe(400);
    expect((await t.connections()).map((c) => c.project_id)).toEqual([t.projectId]);
  });

  it("refuses the same account by its payments when the account ID cannot be read", async () => {
    const t = await setup();
    t.fake.grant(KEY_A, "acct_A", { account: false });
    t.fake.grant(KEY_A2, "acct_A", { account: false });
    t.acct.charges.push(charge("ch_1"));
    await t.connected(KEY_A);
    const res = await t.connect(KEY_A2, t.otherId);
    expect(errorIn(await res.text())).toMatch(/already connected to a project/);
    expect(await t.connections()).toHaveLength(1);
  });

  it("removes a new connection whose first import finds another project's payments", async () => {
    const t = await setup();
    t.fake.grant(KEY_A, "acct_A", { account: false });
    t.fake.grant(KEY_A2, "acct_A", { account: false });
    // More than a page of newer payments hides the shared one from the check at connect time.
    t.acct.charges.push(charge("ch_shared", { daysAgo: 20 }));
    await t.connected(KEY_A);
    for (let i = 0; i < 100; i++) t.acct.charges.push(charge(`ch_new_${i}`, { daysAgo: i / 200 }));
    expect((await t.connect(KEY_A2, t.otherId)).status).toBe(302);
    await t.stripe.idle();
    expect((await t.connections()).map((c) => c.project_id)).toEqual([t.projectId]);
    expect(await t.payments()).toMatchObject([{ charge_id: "ch_shared", project_id: t.projectId }]);
    expect(await t.settings(t.otherId)).toContain("Connect Stripe");
  });

  it("lets only the owner connect, disconnect or re-import, even on a shared project", async () => {
    const t = await setup();
    await t.connected();
    const boss = await signIn(t.app, t.oidc, {
      sub: "boss",
      slackId: testConfig.superadminSlackId,
    });
    // The admin can see the shared project...
    expect((await boss.get(`/projects/${t.projectId}`)).status).toBe(200);
    // ...but can change nothing about its Stripe connection.
    t.fake.account("acct_B", KEY_B);
    const before = await t.connections();
    for (const action of ["connect", "disconnect", "sync"]) {
      const res = await boss.post(`/projects/${t.projectId}/stripe/${action}`, { key: KEY_B });
      expect(res.status, action).toBe(404);
    }
    expect(await t.connections()).toEqual(before);
    // A request from another site is refused before it reaches the route.
    const cross = await t.owner.post(
      `/projects/${t.projectId}/stripe/disconnect`,
      {},
      "https://evil.example",
    );
    expect(cross.status).toBe(403);
    expect(await t.connections()).toHaveLength(1);
  });
});

describe("replacing the key", () => {
  it("accepts a new key for the same account and clears a rejected state", async () => {
    const t = await setup();
    t.acct.charges.push(charge("ch_1"));
    await t.connected(KEY_A);
    t.fake.keys.delete(KEY_A);
    expect(await t.stripe.sync(t.projectId, SYNC_DAYS.hourly)).toBe("rejected");
    expect(await t.connections()).toMatchObject([{ sync_error: "key_rejected" }]);

    t.acct.charges.push(charge("ch_2"));
    expect((await t.connect(KEY_A2)).status).toBe(302);
    await t.stripe.idle();
    const [conn] = await t.connections();
    expect(conn).toMatchObject({
      key_last4: "aaaa",
      sync_error: null,
      stripe_account_id: "acct_A",
    });
    expect(decryptKey(SECRET, t.projectId, conn!.key_ciphertext)).toBe(KEY_A2);
    expect((await t.payments()).map((p) => p.charge_id)).toEqual(["ch_1", "ch_2"]);
  });

  it("refuses a key for a different account and leaves the connection as it was", async () => {
    const t = await setup();
    t.acct.charges.push(charge("ch_1"));
    await t.connected(KEY_A);
    const before = await t.connections();
    t.fake.account("acct_B", KEY_B).charges.push(charge("ch_b"));
    const res = await t.connect(KEY_B);
    expect(res.status).toBe(400);
    expect(errorIn(await res.text())).toMatch(/different Stripe account/);
    expect(await t.connections()).toEqual(before);

    // The same holds when neither key can read its account ID: a stored payment decides.
    await sql`update stripe_connections set stripe_account_id = null`;
    t.fake.grant(KEY_B, "acct_B", { account: false });
    expect(errorIn(await (await t.connect(KEY_B)).text())).toMatch(/different Stripe account/);
    t.fake.grant(KEY_A2, "acct_A", { account: false });
    expect((await t.connect(KEY_A2)).status).toBe(302);
    await t.stripe.idle();
    expect((await t.payments()).map((p) => p.charge_id)).toEqual(["ch_1"]);
  });
});

describe("disconnecting", () => {
  it("removes the key and payments on disconnect, and stops reading the account", async () => {
    const t = await setup();
    t.acct.charges.push(charge("ch_1"));
    await t.connected();
    await sql`insert into reported_sales (project_id, amount, currency) values (${t.projectId}, 5, 'USD')`;
    const res = await t.owner.post(`/projects/${t.projectId}/stripe/disconnect`);
    expect(res.status).toBe(302);
    expect(await t.connections()).toHaveLength(0);
    expect(await t.payments()).toHaveLength(0);
    // Reported sales are the project's own and stay.
    expect(await sql`select 1 from reported_sales`).toHaveLength(1);
    t.fake.requests.length = 0;
    await t.stripe.syncAll(SYNC_DAYS.hourly);
    expect(t.fake.requests).toHaveLength(0);
    expect(await t.settings()).toContain("Connect Stripe");
  });

  it("removes the key, payments and reported sales when the project is deleted", async () => {
    const t = await setup();
    t.acct.charges.push(charge("ch_1"));
    await t.connected();
    await sql`insert into reported_sales (project_id, amount, currency) values (${t.projectId}, 5, 'USD')`;
    await t.owner.post(`/projects/${t.projectId}/delete`, { confirm: "shop" });
    expect(await sql`select 1 from projects where id = ${t.projectId}`).toHaveLength(0);
    expect(await t.connections()).toHaveLength(0);
    expect(await t.payments()).toHaveLength(0);
    expect(await sql`select 1 from reported_sales`).toHaveLength(0);
  });
});

describe("Stripe section of project settings", () => {
  const section = (html: string) =>
    /<div class="panel" id="stripe">.*?<\/div>\s*<div class="panel">/s.exec(html)![0];

  it("explains what is read and stored when unconnected", async () => {
    const t = await setup();
    const html = section(await t.settings());
    // One click: the name and the two read permissions are already filled in, and nothing more.
    expect(html).toContain(
      'href="https://dashboard.stripe.com/apikeys/create?name=Hack%20a%20Track&amp;permissions[0]=rak_charge_read&amp;permissions[1]=rak_dispute_read"',
    );
    expect(html).not.toMatch(/rak_\w+_write|permissions\[2\]|acct_/);
    expect(html).toContain("Do not change the permissions");
    expect(html).toContain("Do not delete the key in Stripe");
    expect(html).toContain("no customer names, emails, card details or descriptions");
    expect(html).toContain("stored encrypted and is never shown again");
    expect(html).toMatch(/<input type="password"[^>]*name="key"[^>]*autocomplete="off"/);
    expect(html).toContain("Connect Stripe");
    expect(html).not.toContain("Disconnect Stripe");
  });

  it("shows importing, then connected with the last four characters and never the key", async () => {
    const t = await setup();
    // Hold the first import back so the page is seen while it runs.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = t.reader.listDisputes;
    let calls = 0;
    t.reader.listDisputes = async (...args) => {
      if (++calls === 2) await gate;
      return real(...args);
    };
    await t.connect(KEY_A);
    const importing = section(await t.settings());
    expect(importing).toContain('data-stripe="importing"');
    expect(importing).toContain("Importing the last 30 days");
    release();
    await t.stripe.idle();

    const html = await t.settings();
    const connected = section(html);
    expect(connected).toContain('data-stripe="connected"');
    expect(connected).toMatch(
      /key ending in <code>aaaa<\/code>\. Last refreshed \d{4}-\d\d-\d\d \d\d:\d\d UTC/,
    );
    expect(connected).toContain("Re-import the last 90 days");
    expect(connected).toContain("Disconnect Stripe");
    expect(connected).toContain("cannot delete the key at Stripe");
    expect(html).not.toContain(KEY_A);
    expect(html).not.toContain("rk_live_A");
  });

  it("shows a rejected key with a form to replace it", async () => {
    const t = await setup();
    await t.connected();
    t.fake.keys.delete(KEY_A);
    await t.stripe.syncAll(SYNC_DAYS.hourly);
    const html = section(await t.settings());
    expect(html).toContain('data-stripe="rejected"');
    expect(html).toContain("Stripe no longer accepts the key ending in aaaa");
    expect(html).toContain("New restricted key");
    expect(html).not.toContain("Re-import");
    expect(html).toContain("Disconnect Stripe");
  });

  it("re-imports on request", async () => {
    const t = await setup();
    await t.connected();
    t.acct.charges.push(charge("ch_late", { daysAgo: 80 }));
    const res = await t.owner.post(`/projects/${t.projectId}/stripe/sync`);
    expect(res.headers.get("location")).toBe(
      `/projects/${t.projectId}/settings?stripe=started#stripe`,
    );
    await t.stripe.idle();
    expect((await t.payments()).map((p) => p.charge_id)).toEqual(["ch_late"]);
    expect(
      await (await t.owner.get(`/projects/${t.projectId}/settings?stripe=started`)).text(),
    ).toContain("Re-import started");
  });
});

describe("mapping a charge", () => {
  it("keeps exactly five fields", () => {
    const mapped = mapCharge(
      charge("ch_1", {
        amount: 2500,
        amount_refunded: 500,
        currency: "eur",
        created: 1_800_000_000,
      }),
    );
    expect(mapped).toEqual({
      chargeId: "ch_1",
      createdAt: new Date(1_800_000_000_000),
      currency: "EUR",
      amount: 2500,
      amountRefunded: 500,
    });
  });

  it("skips failed, uncaptured and test-mode charges", () => {
    expect(mapCharge(charge("a", { status: "failed", paid: false }))).toBeNull();
    expect(mapCharge(charge("b", { status: "pending" }))).toBeNull();
    expect(mapCharge(charge("c", { captured: false }))).toBeNull();
    expect(mapCharge(charge("d", { livemode: false }))).toBeNull();
    expect(mapCharge(charge("d", { livemode: false }), true)).not.toBeNull();
    expect(mapCharge(charge("e", { amount: 1.5, amount_captured: 1.5 }))).toBeNull();
  });

  it("counts a dispute only while the funds are withdrawn", () => {
    const d = (charge: string, status: string, amount = 1000) => ({
      id: `dp_${charge}${status}`,
      charge,
      status,
      amount,
      created: 0,
    });
    expect([
      ...mapDisputes([
        d("ch_open", "needs_response"),
        d("ch_review", "under_review"),
        d("ch_lost", "lost"),
        d("ch_won", "won"),
        d("ch_inquiry", "warning_needs_response"),
        d("ch_closed", "warning_closed"),
      ]),
    ]).toEqual([
      ["ch_open", 1000],
      ["ch_review", 1000],
      ["ch_lost", 1000],
      ["ch_won", 0],
      ["ch_inquiry", 0],
      ["ch_closed", 0],
    ]);
  });
});

describe("syncing payments", () => {
  const stored = async () =>
    (
      await sql`select charge_id, amount, amount_refunded, amount_disputed from stripe_payments order by charge_id`
    ).map((p) => [
      p.charge_id,
      Number(p.amount),
      Number(p.amount_refunded),
      Number(p.amount_disputed),
    ]);

  it("records a payment once however often it is read", async () => {
    const t = await setup();
    t.acct.charges.push(
      charge("ch_1"),
      charge("ch_failed", { status: "failed", paid: false }),
      charge("ch_test", { livemode: false }),
    );
    await t.connected();
    const first = await t.payments();
    expect(first.map((p) => p.charge_id)).toEqual(["ch_1"]);
    expect(await t.stripe.sync(t.projectId, SYNC_DAYS.hourly)).toBe("synced");
    expect(await t.stripe.sync(t.projectId, SYNC_DAYS.daily)).toBe("synced");
    expect(await t.payments()).toEqual(first);
  });

  it("follows a partial then a full refund, and never lowers a refund", async () => {
    const t = await setup();
    const c = charge("ch_1");
    t.acct.charges.push(c);
    await t.connected();
    expect(await stored()).toEqual([["ch_1", 10_000, 0, 0]]);
    c.amount_refunded = 4000;
    await t.stripe.sync(t.projectId, SYNC_DAYS.hourly);
    expect(await stored()).toEqual([["ch_1", 10_000, 4000, 0]]);
    c.amount_refunded = 10_000;
    await t.stripe.sync(t.projectId, SYNC_DAYS.hourly);
    expect(await stored()).toEqual([["ch_1", 10_000, 10_000, 0]]);
    // An older reading arriving late changes nothing.
    c.amount_refunded = 4000;
    await t.stripe.sync(t.projectId, SYNC_DAYS.hourly);
    expect(await stored()).toEqual([["ch_1", 10_000, 10_000, 0]]);
  });

  it("follows a dispute from opened to lost, and clears it when won", async () => {
    const t = await setup();
    t.acct.charges.push(charge("ch_1"), charge("ch_2"));
    await t.connected();
    const dispute = {
      id: "dp_1",
      charge: "ch_1",
      amount: 10_000,
      status: "needs_response",
      created: daysAgo(0.5),
    };
    t.acct.disputes.push(dispute, {
      id: "dp_x",
      charge: "ch_unknown",
      amount: 5,
      status: "lost",
      created: daysAgo(0.5),
    });
    await t.stripe.sync(t.projectId, SYNC_DAYS.hourly);
    expect(await stored()).toEqual([
      ["ch_1", 10_000, 0, 10_000],
      ["ch_2", 10_000, 0, 0],
    ]);
    dispute.status = "lost";
    await t.stripe.sync(t.projectId, SYNC_DAYS.hourly);
    expect(await stored()).toEqual([
      ["ch_1", 10_000, 0, 10_000],
      ["ch_2", 10_000, 0, 0],
    ]);
    dispute.status = "won";
    await t.stripe.sync(t.projectId, SYNC_DAYS.hourly);
    expect(await stored()).toEqual([
      ["ch_1", 10_000, 0, 0],
      ["ch_2", 10_000, 0, 0],
    ]);
  });

  it("stores no customer details anywhere, and logs none", async () => {
    const t = await setup();
    const logs = [vi.spyOn(console, "error"), vi.spyOn(console, "log"), vi.spyOn(console, "warn")];
    t.acct.charges.push(charge("ch_1"), charge("ch_2", { amount_refunded: 100 }));
    t.acct.disputes.push({
      id: "dp_1",
      charge: "ch_1",
      amount: 10_000,
      status: "lost",
      created: daysAgo(0.5),
    });
    await t.connected();
    await t.stripe.syncAll(SYNC_DAYS.daily);
    expect(await t.payments()).toHaveLength(2);
    const tables = await sql<{ name: string }[]>`
      select table_name as name from information_schema.tables where table_schema = 'public'`;
    let dump = "";
    for (const { name } of tables) {
      dump += JSON.stringify(await sql.unsafe(`select row_to_json(t) from "${name}" t`));
    }
    dump += JSON.stringify(logs.map((l) => l.mock.calls));
    for (const secret of [
      "Grace",
      "Hopper",
      "grace@customer.test",
      "FINGERPRINTxyz",
      "Secret plan",
      "owner@shop.test",
      KEY_A,
    ]) {
      expect(dump, secret).not.toContain(secret);
    }
    // The columns themselves leave no room for more.
    const columns = await sql<{ name: string }[]>`
      select column_name as name from information_schema.columns
      where table_name = 'stripe_payments' order by 1`;
    expect(columns.map((c) => c.name)).toEqual([
      "amount",
      "amount_disputed",
      "amount_refunded",
      "charge_id",
      "created_at",
      "currency",
      "project_id",
      "usd_rate",
    ]);
  });

  it("marks a rejected key and stops using it, but retries after a temporary failure", async () => {
    const t = await setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    t.acct.charges.push(charge("ch_1"));
    await t.connected();
    const before = (await t.connections())[0]!.last_synced_at;

    t.fake.down = 500;
    expect(await t.stripe.sync(t.projectId, SYNC_DAYS.hourly)).toBe("failed");
    t.fake.down = "network";
    expect(await t.stripe.sync(t.projectId, SYNC_DAYS.hourly)).toBe("failed");
    expect(await t.connections()).toMatchObject([{ sync_error: null, last_synced_at: before }]);
    t.fake.down = false;
    expect(await t.stripe.sync(t.projectId, SYNC_DAYS.hourly)).toBe("synced");

    t.fake.keys.delete(KEY_A);
    expect(await t.stripe.sync(t.projectId, SYNC_DAYS.hourly)).toBe("rejected");
    expect(await t.connections()).toMatchObject([{ sync_error: "key_rejected" }]);
    // Figures already stored stay.
    expect(await t.payments()).toHaveLength(1);
    t.fake.requests.length = 0;
    expect(await t.stripe.sync(t.projectId, SYNC_DAYS.hourly)).toBe("skipped");
    expect(await t.stripe.syncAll(SYNC_DAYS.hourly)).toMatchObject({ synced: 0, rejected: 0 });
    expect(t.fake.requests).toHaveLength(0);
    expect(JSON.stringify(log.mock.calls)).not.toContain("rk_live");
  });

  it("treats a key that lost its permission, or cannot be decrypted, as rejected", async () => {
    const t = await setup();
    await t.connected();
    t.fake.grant(KEY_A, "acct_A", { disputes: false });
    expect(await t.stripe.sync(t.projectId, SYNC_DAYS.hourly)).toBe("rejected");

    t.fake.account("acct_B", KEY_B);
    await t.connected(KEY_B, t.otherId);
    await sql`update stripe_connections set key_ciphertext = 'v1.AAAA.BBBB.CCCC' where project_id = ${t.otherId}`;
    expect(await t.stripe.sync(t.otherId, SYNC_DAYS.hourly)).toBe("rejected");
  });

  it("syncs every working connection, and one failing does not stop the others", async () => {
    const t = await setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    t.acct.charges.push(charge("ch_a"));
    await t.connected(KEY_A);
    const b = t.fake.account("acct_B", KEY_B);
    await t.connected(KEY_B, t.otherId);
    const eve = await signIn(t.app, t.oidc, { sub: "eve" });
    const eveId = await createProjectVia(eve, "eve-shop");
    const c = t.fake.account("acct_C", "rk_live_CCCCcccc4444cccc");
    await eve.post(`/projects/${eveId}/stripe/connect`, { key: "rk_live_CCCCcccc4444cccc" });
    await t.stripe.idle();

    t.acct.charges.push(charge("ch_a2"));
    b.charges.push(charge("ch_b"));
    c.charges.push(charge("ch_c"));
    t.fake.keys.delete(KEY_A);
    const real = t.reader.listCharges;
    t.reader.listCharges = async (key, since) => {
      if (key === KEY_B) throw new Error("unexpected trouble");
      return real(key, since);
    };
    expect(await t.stripe.syncAll(SYNC_DAYS.hourly)).toEqual({
      synced: 1,
      rejected: 1,
      failed: 1,
      skipped: 0,
      taken: 0,
    });
    expect((await t.payments()).map((p) => p.charge_id)).toEqual(["ch_a", "ch_c"]);
    // The next run leaves the rejected one alone and picks the failed one up.
    t.reader.listCharges = real;
    expect(await t.stripe.syncAll(SYNC_DAYS.hourly)).toEqual({
      synced: 2,
      rejected: 0,
      failed: 0,
      skipped: 0,
      taken: 0,
    });
    expect((await t.payments()).map((p) => p.charge_id)).toEqual(["ch_a", "ch_b", "ch_c"]);
  });
});

describe("US dollar conversion", () => {
  const ECB = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope><Cube>
<Cube time="2026-12-11"><Cube currency="USD" rate="1.1000"/><Cube currency="JPY" rate="165.00"/><Cube currency="GBP" rate="0.8800"/></Cube>
<Cube time="2026-12-10"><Cube currency="USD" rate="1.2000"/><Cube currency="JPY" rate="150.00"/></Cube>
</Cube></gesmes:Envelope>`;
  const at = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
  const rates = async () =>
    Object.fromEntries(
      (await sql`select charge_id, usd_rate from stripe_payments`).map((p) => [
        p.charge_id,
        p.usd_rate,
      ]),
    );

  it("turns the ECB's euro rates into dollars per unit", () => {
    const parsed = parseEcbRates(ECB);
    const find = (day: string, currency: string) =>
      parsed.find((r) => r.day === day && r.currency === currency)?.usdPerUnit;
    expect(find("2026-12-11", "EUR")).toBeCloseTo(1.1);
    expect(find("2026-12-11", "JPY")).toBeCloseTo(1.1 / 165);
    expect(find("2026-12-11", "GBP")).toBeCloseTo(1.25);
    expect(find("2026-12-10", "EUR")).toBeCloseTo(1.2);
    expect(find("2026-12-10", "GBP")).toBeUndefined();
    expect(parsed.some((r) => r.currency === "USD")).toBe(false);
    expect(parseEcbRates("<html>not rates</html>")).toEqual([]);
  });

  it("gives each payment its day's rate, the last earlier one at a weekend, and none when unlisted", async () => {
    const t = await setup();
    await storeRates(sql, parseEcbRates(ECB));
    t.acct.charges.push(
      charge("ch_eur", { currency: "eur", created: at("2026-12-11T15:00:00Z") }),
      charge("ch_eur_before", { currency: "eur", created: at("2026-12-10T23:59:59Z") }),
      // Saturday: Friday's rate applies.
      charge("ch_weekend", { currency: "eur", created: at("2026-12-12T10:00:00Z") }),
      charge("ch_jpy", { currency: "jpy", amount: 1200, created: at("2026-12-11T01:00:00Z") }),
      charge("ch_usd", { created: at("2026-12-11T01:00:00Z") }),
      charge("ch_xof", { currency: "xof", created: at("2026-12-11T01:00:00Z") }),
      // Before any stored rate: nothing to fall back to.
      charge("ch_early", { currency: "eur", created: at("2026-12-09T12:00:00Z") }),
    );
    await t.connect(KEY_A);
    await t.stripe.idle();
    await t.stripe.sync(t.projectId, 400);
    const got = await rates();
    expect(got.ch_eur).toBeCloseTo(1.1);
    expect(got.ch_eur_before).toBeCloseTo(1.2);
    expect(got.ch_weekend).toBeCloseTo(1.1);
    expect(got.ch_jpy).toBeCloseTo(1.1 / 165);
    expect(got.ch_usd).toBe(1);
    expect(got.ch_xof).toBeNull();
    expect(got.ch_early).toBeNull();

    // A later change of rate leaves stored payments alone, and a stored day is never rewritten.
    await storeRates(sql, [{ day: "2026-12-11", currency: "EUR", usdPerUnit: 9 }]);
    await sql`update fx_rates set usd_per_unit = 5 where currency = 'EUR'`;
    await t.stripe.sync(t.projectId, 400);
    expect((await rates()).ch_eur).toBeCloseTo(1.1);

    // Rates arriving later convert what was waiting, and only that.
    await storeRates(sql, [{ day: "2026-12-09", currency: "EUR", usdPerUnit: 1.3 }]);
    expect(await convertPending(sql)).toBe(1);
    const after = await rates();
    expect(after.ch_early).toBeCloseTo(1.3);
    expect(after.ch_xof).toBeNull();
    expect(after.ch_eur).toBeCloseTo(1.1);
  });

  it("fetches the ECB file, stores it, and reports a failed fetch", async () => {
    const urls: string[] = [];
    const ok: typeof fetch = async (url) => {
      urls.push(String(url));
      return new Response(ECB);
    };
    expect(await refreshRates(sql, ok)).toBe(5);
    expect(await refreshRates(sql, ok)).toBe(0);
    expect(urls[0]).toContain("ecb.europa.eu");
    await expect(refreshRates(sql, async () => new Response("", { status: 503 }))).rejects.toThrow(
      /503/,
    );
    expect(await sql`select 1 from fx_rates`).toHaveLength(5);
  });
});

describe("verified payment retention", () => {
  it("removes payments older than the retention period and keeps the rest", async () => {
    const t = await setup();
    await t.connected();
    const now = new Date("2026-12-17T12:00:00Z");
    const row = (charge_id: string, created_at: string) => ({
      charge_id,
      project_id: t.projectId,
      created_at,
      currency: "USD",
      amount: 100,
    });
    await sql`insert into stripe_payments ${sql([
      row("old", "2025-10-31T23:59:59Z"),
      row("edge", "2025-11-01T00:00:00Z"),
      row("new", "2026-12-10T00:00:00Z"),
    ])}`;
    expect(await deleteExpiredPayments(sql, 13, now)).toBe(1);
    expect((await t.payments()).map((p) => p.charge_id)).toEqual(["edge", "new"]);
    expect(await deleteExpiredPayments(sql, 13, now)).toBe(0);
  });
});
