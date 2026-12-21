import { describe, expect, it } from "vitest";
import type { Viewer } from "../src/auth/viewer.ts";
import { resolveOwnedProject, resolveProject } from "../src/projects.ts";
import { roleFor } from "../src/roles.ts";
import { createProjectVia, makeApp, signIn, testConfig, useDb } from "./helpers.ts";

const sql = useDb();
const SUPER = testConfig.superadminSlackId;
const ADMIN = "U0ADMIN01";

async function world() {
  const ctx = makeApp(sql);
  const { app, oidc } = ctx;
  const superadmin = await signIn(app, oidc, { sub: "super", slackId: SUPER });
  const owner = await signIn(app, oidc, { sub: "owner", slackId: "U0OWNER01" });
  const other = await signIn(app, oidc, { sub: "other", slackId: "U0OTHER01" });
  const admin = await signIn(app, oidc, { sub: "admin", slackId: ADMIN });
  await superadmin.post("/admin/admins", { slack_id: ADMIN });
  const shared = await createProjectVia(owner, "shared-site", true);
  const unshared = await createProjectVia(owner, "private-site", false);
  return { ...ctx, superadmin, owner, other, admin, shared, unshared };
}

async function viewerFor(sub: string): Promise<Viewer> {
  const [u] = await sql`select id, email, name, slack_id from users where oauth_sub = ${sub}`;
  const role = await roleFor(sql, testConfig, u!.slack_id);
  return {
    id: u!.id,
    sub,
    email: u!.email,
    name: u!.name,
    slackId: u!.slack_id,
    role,
    isAdmin: role !== "user",
    via: "session",
  };
}

describe("role resolution", () => {
  it("derives the role from the Slack ID on each call", async () => {
    const [u] =
      await sql`insert into users (oauth_sub, email) values ('x', 'x@x.test') returning id`;
    expect(await roleFor(sql, testConfig, null)).toBe("user");
    expect(await roleFor(sql, testConfig, "U0NOBODY1")).toBe("user");
    expect(await roleFor(sql, testConfig, SUPER)).toBe("superadmin");
    await sql`insert into admins (slack_id, added_by_user_id) values (${ADMIN}, ${u!.id})`;
    expect(await roleFor(sql, testConfig, ADMIN)).toBe("admin");
    await sql`delete from admins`;
    expect(await roleFor(sql, testConfig, ADMIN)).toBe("user");
  });
});

describe("project visibility", () => {
  it("follows the single rule for every viewer and project kind", async () => {
    const w = await world();
    //        viewer      shared   unshared
    const table: [string, boolean, boolean][] = [
      ["owner", true, true],
      ["other", false, false],
      ["admin", true, false],
      ["super", true, false],
    ];
    for (const [sub, seesShared, seesUnshared] of table) {
      const viewer = await viewerFor(sub);
      expect(Boolean(await resolveProject(sql, viewer, w.shared)), `${sub} shared`).toBe(
        seesShared,
      );
      expect(Boolean(await resolveProject(sql, viewer, w.unshared)), `${sub} unshared`).toBe(
        seesUnshared,
      );
      // Only the owner may change a project, whatever the role.
      const owns = sub === "owner";
      expect(Boolean(await resolveOwnedProject(sql, viewer, w.shared)), `${sub} owns`).toBe(owns);
    }
    expect(await resolveProject(sql, await viewerFor("owner"), "not-a-uuid")).toBeNull();
  });

  it("answers an invisible project exactly like a missing one", async () => {
    const w = await world();
    const missing = "00000000-0000-4000-8000-000000000000";
    for (const who of [w.other, w.admin, w.superadmin]) {
      const hidden = await who.get(`/projects/${w.unshared}`);
      const absent = await who.get(`/projects/${missing}`);
      expect(hidden.status).toBe(404);
      expect(await hidden.text()).toBe(await absent.text());
    }
  });

  it("shows an admin the same dashboard and lists own plus shared projects only", async () => {
    const w = await world();
    expect((await w.admin.get(`/projects/${w.shared}`)).status).toBe(200);
    await createProjectVia(w.admin, "admins-own", false);
    const list = await (await w.admin.get("/admin/projects")).text();
    expect(list).toContain("shared-site");
    expect(list).toContain("admins-own");
    expect(list).not.toContain("private-site");
    expect((await w.other.get("/admin/projects")).status).toBe(403);
  });

  it("keeps elevated access read-only", async () => {
    const w = await world();
    for (const who of [w.admin, w.superadmin]) {
      expect((await who.get(`/projects/${w.shared}/settings`)).status).toBe(404);
      expect((await who.post(`/projects/${w.shared}/settings`, { name: "hacked" })).status).toBe(
        404,
      );
      expect((await who.post(`/projects/${w.shared}/rotate-key`)).status).toBe(404);
      expect(
        (await who.post(`/projects/${w.shared}/delete`, { confirm: "shared-site" })).status,
      ).toBe(404);
    }
    const [p] = await sql`select name from projects where id = ${w.shared}`;
    expect(p!.name).toBe("shared-site");
  });

  it("hides a project from admins as soon as its owner stops sharing", async () => {
    const w = await world();
    expect((await w.admin.get(`/projects/${w.shared}`)).status).toBe(200);
    await w.owner.post(`/projects/${w.shared}/settings`, { name: "shared-site", origins: "" });
    expect((await w.admin.get(`/projects/${w.shared}`)).status).toBe(404);
  });
});

describe("admin management", () => {
  it("lets only the superadmin open or use admin management", async () => {
    const w = await world();
    for (const who of [w.admin, w.owner]) {
      expect((await who.get("/admin/admins")).status).toBe(403);
      expect((await who.post("/admin/admins", { slack_id: "U0EVIL001" })).status).toBe(403);
      expect((await who.post("/admin/admins/remove", { slack_id: ADMIN })).status).toBe(403);
    }
    expect((await sql`select slack_id from admins`).map((r) => r.slack_id)).toEqual([ADMIN]);
    expect((await w.superadmin.get("/admin/admins")).status).toBe(200);
  });

  it("records every grant and removal with actor and time", async () => {
    const w = await world();
    await w.superadmin.post("/admin/admins/remove", { slack_id: ADMIN });
    const changes = await sql`
      select c.action, c.slack_id, u.oauth_sub as actor, c.at
      from admin_changes c join users u on u.id = c.actor_user_id order by c.id`;
    expect(changes.map((c) => [c.action, c.slack_id, c.actor])).toEqual([
      ["add", ADMIN, "super"],
      ["remove", ADMIN, "super"],
    ]);
    expect(changes[0]!.at).toBeInstanceOf(Date);
    const page = await (await w.superadmin.get("/admin/admins")).text();
    expect(page).toContain("Added");
    expect(page).toContain("Removed");
  });

  it("refuses to add or remove the superadmin, and rejects malformed or duplicate IDs", async () => {
    const w = await world();
    for (const [path, id] of [
      ["/admin/admins", SUPER],
      ["/admin/admins/remove", SUPER],
      ["/admin/admins", "not a slack id"],
      ["/admin/admins", ADMIN],
      ["/admin/admins/remove", "U0NOTADMIN"],
    ] as const) {
      expect((await w.superadmin.post(path, { slack_id: id })).status, `${path} ${id}`).toBe(400);
    }
    expect((await sql`select count(*)::int as n from admin_changes`)[0]!.n).toBe(1);
    expect(await roleFor(sql, testConfig, SUPER)).toBe("superadmin");
  });

  it("grants access to someone added before their first sign-in", async () => {
    const w = await world();
    await w.superadmin.post("/admin/admins", { slack_id: "U0FUTURE01" });
    const page = await (await w.superadmin.get("/admin/admins")).text();
    expect(page).toContain("Has not signed in yet");
    const newcomer = await signIn(w.app, w.oidc, { sub: "new", slackId: "U0FUTURE01" });
    expect((await newcomer.get(`/projects/${w.shared}`)).status).toBe(200);
  });

  it("revokes immediately for an open session and for a personal access token", async () => {
    const w = await world();
    const html = await (await w.admin.post("/tokens", { name: "cli" })).text();
    const token = /<pre>(pat_[A-Za-z0-9_-]+)<\/pre>/.exec(html)![1]!;
    const viaToken = () =>
      w.app.request(`/projects/${w.shared}/export.csv`, {
        headers: { authorization: `Bearer ${token}` },
      });
    expect((await w.admin.get(`/projects/${w.shared}`)).status).toBe(200);
    expect((await viaToken()).status).toBe(200);

    await w.superadmin.post("/admin/admins/remove", { slack_id: ADMIN });

    expect((await w.admin.get(`/projects/${w.shared}`)).status).toBe(404);
    expect((await viaToken()).status).toBe(404);
    expect((await w.admin.get("/admin/projects")).status).toBe(403);
  });
});
