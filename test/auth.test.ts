import { describe, expect, it } from "vitest";
import { createOidcClient, pkceChallenge, SCOPES } from "../src/auth/oidc.ts";
import { createProjectVia, makeApp, ORIGIN, signIn, testConfig, useDb } from "./helpers.ts";

const sql = useDb();

describe("sign in with Hack Club OAuth", () => {
  it("creates an account on first sign-in", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "ident!a", email: "ada@x.test", name: "Ada" });
    const users = await sql`select oauth_sub, email, name, slack_id from users`;
    expect(users).toEqual([
      { oauth_sub: "ident!a", email: "ada@x.test", name: "Ada", slack_id: null },
    ]);
    const home = await c.get("/");
    expect(await home.text()).toContain("Your projects");
  });

  it("reuses the account and refreshes email, name and Slack ID", async () => {
    const { app, oidc } = makeApp(sql);
    const first = await signIn(app, oidc, { sub: "ident!a", email: "old@x.test" });
    await first.post("/projects", { name: "site", shared: "on" });
    await signIn(app, oidc, {
      sub: "ident!a",
      email: "new@x.test",
      name: "Ada L",
      slackId: "U0ADA0001",
    });
    const users = await sql`select email, name, slack_id from users`;
    expect(users).toEqual([{ email: "new@x.test", name: "Ada L", slack_id: "U0ADA0001" }]);
    expect((await sql`select count(*)::int as n from projects`)[0]!.n).toBe(1);
  });

  it("signs in an account with no Slack ID as a regular user", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "ident!a", slackId: null });
    expect((await c.get("/admin/projects")).status).toBe(403);
  });

  it("rejects a callback whose state does not match", async () => {
    const { app } = makeApp(sql);
    const start = await app.request("/auth/login");
    const cookie = start.headers.getSetCookie()[0]!.split(";")[0]!;
    const res = await app.request("/auth/callback?code=c&state=forged", { headers: { cookie } });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("could not be verified");
    expect(res.headers.getSetCookie().some((c) => c.startsWith("sid="))).toBe(false);
    expect((await sql`select count(*)::int as n from users`)[0]!.n).toBe(0);
  });

  it("shows an error when the provider reports a cancelled flow or the exchange fails", async () => {
    const { app, oidc } = makeApp(sql);
    const cancelled = await app.request("/auth/callback?error=access_denied");
    expect(cancelled.status).toBe(400);
    oidc.claims = new Error("provider down");
    const start = await app.request("/auth/login");
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const failed = await app.request(`/auth/callback?code=c&state=${state}`, {
      headers: { cookie: start.headers.getSetCookie()[0]!.split(";")[0]! },
    });
    expect(failed.status).toBe(400);
    expect(await failed.text()).toContain("Sign-in failed");
    expect((await sql`select count(*)::int as n from sessions`)[0]!.n).toBe(0);
  });
});

describe("sessions", () => {
  it("redirects unauthenticated dashboard requests to sign-in", async () => {
    const { app } = makeApp(sql);
    for (const path of ["/projects/new", "/tokens", "/admin/admins"]) {
      const res = await app.request(path);
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/auth/login");
    }
  });

  it("sets an HttpOnly, SameSite=Lax cookie and stores only its hash", async () => {
    const { app, oidc } = makeApp(sql);
    oidc.claims = { sub: "s", email: "s@x.test", name: "", slackId: null };
    const start = await app.request("/auth/login");
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const done = await app.request(`/auth/callback?code=c&state=${state}`, {
      headers: { cookie: start.headers.getSetCookie()[0]!.split(";")[0]! },
    });
    const sid = done.headers.getSetCookie().find((c) => c.startsWith("sid="))!;
    expect(sid).toMatch(/HttpOnly/i);
    expect(sid).toMatch(/SameSite=Lax/i);
    const value = sid.split(";")[0]!.slice(4);
    expect((await sql`select id from sessions`)[0]!.id).not.toBe(value);
  });

  it("treats a signed-out session as unauthenticated", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    expect((await c.get("/tokens")).status).toBe(200);
    expect((await c.post("/auth/logout")).status).toBe(302);
    expect((await c.get("/tokens")).status).toBe(302);
  });

  it("refuses state-changing requests from another origin", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const res = await c.post("/projects", { name: "evil" }, "https://evil.test");
    expect(res.status).toBe(403);
    expect((await sql`select count(*)::int as n from projects`)[0]!.n).toBe(0);
    expect((await c.post("/auth/logout", {}, "https://evil.test")).status).toBe(403);
  });
});

describe("personal access tokens", () => {
  async function createToken(c: Awaited<ReturnType<typeof signIn>>, name: string) {
    const html = await (await c.post("/tokens", { name })).text();
    return /<pre>(pat_[A-Za-z0-9_-]+)<\/pre>/.exec(html)![1]!;
  }

  it("shows the value once, lists the name without it, and stores only a hash", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const value = await createToken(c, "laptop");
    const list = await (await c.get("/tokens")).text();
    expect(list).toContain("laptop");
    expect(list).not.toContain(value);
    expect((await sql`select token_hash from access_tokens`)[0]!.token_hash).not.toBe(value);
  });

  it("resolves a token to the same viewer as the session and records last use", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const id = await createProjectVia(c, "site");
    const value = await createToken(c, "laptop");
    expect((await c.get("/tokens").then((r) => r.text())).includes("Never")).toBe(true);
    const viaToken = await app.request(`/projects/${id}/export.csv`, {
      headers: { authorization: `Bearer ${value}` },
    });
    const viaSession = await c.get(`/projects/${id}/export.csv`);
    expect(viaToken.status).toBe(200);
    expect(await viaToken.text()).toBe(await viaSession.text());
    expect((await sql`select last_used_at from access_tokens`)[0]!.last_used_at).toBeInstanceOf(
      Date,
    );
    expect((await c.get("/tokens").then((r) => r.text())).includes("Never")).toBe(false);
  });

  it("rejects a revoked token, a garbage token, and a write key", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const id = await createProjectVia(c, "site");
    const value = await createToken(c, "laptop");
    const tokenId = (await sql`select id from access_tokens`)[0]!.id;
    await c.post(`/tokens/${tokenId}/revoke`);
    const writeKey = (await sql`select write_key from projects`)[0]!.write_key;
    for (const bearer of [value, "pat_nope", writeKey]) {
      const res = await app.request(`/projects/${id}/export.csv`, {
        headers: { authorization: `Bearer ${bearer}` },
      });
      expect(res.status).toBe(401);
    }
  });

  it("does not let one user revoke another user's token", async () => {
    const { app, oidc } = makeApp(sql);
    const a = await signIn(app, oidc, { sub: "a" });
    await createToken(a, "mine");
    const b = await signIn(app, oidc, { sub: "b" });
    const tokenId = (await sql`select id from access_tokens`)[0]!.id;
    await b.post(`/tokens/${tokenId}/revoke`);
    expect((await sql`select revoked_at from access_tokens`)[0]!.revoked_at).toBeNull();
  });

  it("ignores a session cookie when an invalid bearer token is sent", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const id = await createProjectVia(c, "site");
    const res = await app.request(`/projects/${id}/export.csv`, {
      headers: { cookie: c.cookie, authorization: "Bearer pat_wrong" },
    });
    expect(res.status).toBe(401);
  });
});

describe("OIDC client", () => {
  const discovery = {
    authorization_endpoint: "https://auth.test/oauth/authorize",
    token_endpoint: "https://auth.test/oauth/token",
    userinfo_endpoint: "https://auth.test/oauth/userinfo",
  };

  function fakeFetch(userinfo: Record<string, unknown>, calls: Request[] = []) {
    const impl = async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      calls.push(req.clone());
      if (req.url.endsWith("/.well-known/openid-configuration")) return Response.json(discovery);
      if (req.url === discovery.token_endpoint) return Response.json({ access_token: "at" });
      if (req.url === discovery.userinfo_endpoint) return Response.json(userinfo);
      return new Response("not found", { status: 404 });
    };
    return { impl: impl as typeof fetch, calls };
  }

  it("builds the authorization URL with the scopes, state and PKCE challenge", async () => {
    const oidc = createOidcClient(testConfig, fakeFetch({}).impl);
    const url = new URL(await oidc.authUrl("st", pkceChallenge("verifier")));
    expect(url.origin + url.pathname).toBe(discovery.authorization_endpoint);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "client-id",
      redirect_uri: `${ORIGIN}/auth/callback`,
      scope: SCOPES,
      state: "st",
      code_challenge_method: "S256",
    });
    expect(SCOPES.split(" ")).toEqual(["openid", "profile", "email", "slack_id"]);
  });

  it("exchanges the code and maps userinfo to claims", async () => {
    const { impl, calls } = fakeFetch({
      sub: "ident!abc",
      email: "ada@x.test",
      name: "Ada",
      slack_id: "U0ADA0001",
    });
    const claims = await createOidcClient(testConfig, impl).exchange("the-code", "verifier");
    expect(claims).toEqual({
      sub: "ident!abc",
      email: "ada@x.test",
      name: "Ada",
      slackId: "U0ADA0001",
    });
    const tokenCall = calls.find((r) => r.url === discovery.token_endpoint)!;
    const form = new URLSearchParams(await tokenCall.text());
    expect(form.get("code")).toBe("the-code");
    expect(form.get("client_secret")).toBe("client-secret");
    expect(form.get("code_verifier")).toBe("verifier");
    const infoCall = calls.find((r) => r.url === discovery.userinfo_endpoint)!;
    expect(infoCall.headers.get("authorization")).toBe("Bearer at");
  });

  it("treats a missing Slack ID as null and a missing email as a failure", async () => {
    const ok = createOidcClient(testConfig, fakeFetch({ sub: "s", email: "e@x.test" }).impl);
    expect(await ok.exchange("c", "v")).toEqual({
      sub: "s",
      email: "e@x.test",
      name: "",
      slackId: null,
    });
    const bad = createOidcClient(testConfig, fakeFetch({ sub: "s" }).impl);
    await expect(bad.exchange("c", "v")).rejects.toThrow(/no subject or email/);
  });
});
