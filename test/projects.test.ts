import { describe, expect, it } from "vitest";
import { parseOrigins, YSWS_NOTICE } from "../src/projects.ts";
import { createProjectVia, makeApp, seedEvents, signIn, useDb } from "./helpers.ts";

const sql = useDb();

const ingest = (app: ReturnType<typeof makeApp>["app"], key: string, origin?: string) =>
  app.request("/ingest", {
    method: "POST",
    headers: origin ? { origin } : {},
    body: JSON.stringify({ key, type: "pageview", visitor: "v1", path: "/" }),
  });

const writeKey = async (id: string) =>
  (await sql`select write_key from projects where id = ${id}`)[0]!.write_key as string;

describe("creating a project", () => {
  it("shows the sharing option ticked by default with the YSWS notice", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const html = await (await c.get("/projects/new")).text();
    expect(html).toContain("Share with the Hack Club team");
    expect(html).toContain(YSWS_NOTICE);
    expect(html).toMatch(/<input type="checkbox" name="shared" checked/);
  });

  it("creates a shared project by default and shows a snippet with its write key", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const id = await createProjectVia(c, "my-site");
    const [p] = await sql`select shared, write_key, owner_id from projects where id = ${id}`;
    expect(p!.shared).toBe(true);
    expect(p!.write_key).toMatch(/^pk_/);
    const setup = await (await c.get(`/projects/${id}/setup`)).text();
    expect(setup).toContain(`data-project=&quot;${p!.write_key}&quot;`);
    expect(setup).toContain("http://localhost:3000/t.js");
  });

  it("creates an unshared project when the option is turned off", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const id = await createProjectVia(c, "secret", false);
    expect((await sql`select shared from projects where id = ${id}`)[0]!.shared).toBe(false);
  });

  it("refuses a duplicate name for the same user but allows it for another", async () => {
    const { app, oidc } = makeApp(sql);
    const a = await signIn(app, oidc, { sub: "a" });
    await createProjectVia(a, "site");
    const dup = await a.post("/projects", { name: " site ", shared: "on" });
    expect(dup.status).toBe(400);
    expect(await dup.text()).toContain("already have a project with that name");
    const b = await signIn(app, oidc, { sub: "b" });
    await createProjectVia(b, "site");
    expect((await sql`select count(*)::int as n from projects`)[0]!.n).toBe(2);
  });

  it("rejects an empty name", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    expect((await c.post("/projects", { name: "   " })).status).toBe(400);
  });
});

describe("project settings", () => {
  it("renames, toggles sharing, and shows the notice again", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const id = await createProjectVia(c, "old");
    expect(await (await c.get(`/projects/${id}/settings`)).text()).toContain(YSWS_NOTICE);
    await c.post(`/projects/${id}/settings`, { name: "new", origins: "" });
    const [p] = await sql`select name, shared from projects where id = ${id}`;
    expect(p).toEqual({ name: "new", shared: false });
  });

  it("rotates the write key: the old key is rejected and the new one accepted", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const id = await createProjectVia(c, "site");
    const oldKey = await writeKey(id);
    expect((await ingest(app, oldKey)).status).toBe(202);
    await c.post(`/projects/${id}/rotate-key`);
    const newKey = await writeKey(id);
    expect(newKey).not.toBe(oldKey);
    expect((await ingest(app, oldKey)).status).toBe(401);
    expect((await ingest(app, newKey)).status).toBe(202);
  });

  it("enforces allowed origins for browsers and accepts anything when the list is empty", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const id = await createProjectVia(c, "site");
    const key = await writeKey(id);
    expect((await ingest(app, key, "https://other.test")).status).toBe(202);
    await c.post(`/projects/${id}/settings`, {
      name: "site",
      shared: "on",
      origins: "https://example.com/some/path\nhttps://app.example.com",
    });
    expect((await sql`select allowed_origins from projects`)[0]!.allowed_origins).toEqual([
      "https://example.com",
      "https://app.example.com",
    ]);
    expect((await ingest(app, key, "https://other.test")).status).toBe(403);
    expect((await ingest(app, key, "https://example.com")).status).toBe(202);
    // No Origin header: a server or native client using the HTTP API.
    expect((await ingest(app, key)).status).toBe(202);
  });

  it("rejects an invalid origin without saving", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const id = await createProjectVia(c, "site");
    const res = await c.post(`/projects/${id}/settings`, { name: "site", origins: "example" });
    expect(res.status).toBe(400);
    expect(() => parseOrigins("ftp://example.com")).toThrow(/http/);
    expect(parseOrigins("https://a.test, https://a.test/x")).toEqual(["https://a.test"]);
  });
});

describe("deleting a project", () => {
  it("deletes nothing when the typed name is wrong", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const id = await createProjectVia(c, "site");
    await seedEvents(sql, id, [{ ts: new Date(), visitor: "v1" }]);
    const res = await c.post(`/projects/${id}/delete`, { confirm: "sight" });
    expect(res.status).toBe(400);
    expect((await sql`select count(*)::int as n from projects`)[0]!.n).toBe(1);
    expect((await sql`select count(*)::int as n from events`)[0]!.n).toBe(1);
  });

  it("removes the project, its events and its key, and leaves other projects alone", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const id = await createProjectVia(c, "site");
    const keep = await createProjectVia(c, "keep");
    const key = await writeKey(id);
    await seedEvents(sql, id, [{ ts: new Date(), visitor: "v1" }]);
    await seedEvents(sql, keep, [{ ts: new Date(), visitor: "v2" }]);
    expect((await ingest(app, key)).status).toBe(202);

    expect((await c.post(`/projects/${id}/delete`, { confirm: "site" })).status).toBe(302);

    expect((await sql`select name from projects`).map((r) => r.name)).toEqual(["keep"]);
    expect((await sql`select visitor_id from events`).map((r) => r.visitor_id)).toEqual(["v2"]);
    expect((await ingest(app, key)).status).toBe(401);
  });
});

describe("empty project", () => {
  it("shows setup instructions on the dashboard until the first event", async () => {
    const { app, oidc } = makeApp(sql);
    const c = await signIn(app, oidc, { sub: "a" });
    const id = await createProjectVia(c, "site");
    const empty = await (await c.get(`/projects/${id}`)).text();
    expect(empty).toContain("Waiting for the first event");
    expect(empty).toContain("data-project=");
    expect(empty).not.toContain('id="reports"');
    await seedEvents(sql, id, [{ ts: new Date(), visitor: "v1" }]);
    const full = await (await c.get(`/projects/${id}`)).text();
    expect(full).toContain('id="reports"');
    expect(full).not.toContain("Waiting for the first event");
  });
});
