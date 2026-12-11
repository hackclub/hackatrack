import { describe, expect, it } from "vitest";
import { buildBoards, computeTotals, publicName } from "../src/leaderboard.ts";
import { createProjectVia, makeApp, type SeedEvent, seedEvents, signIn, useDb } from "./helpers.ts";

const sql = useDb();
const MIN = 60_000;

/** `count` page visits by one visitor, each in its own session unless `gapMinutes` is small. */
function visits(visitor: string, count: number, gapMinutes = 120): SeedEvent[] {
  const start = Date.now() - 5 * 86_400_000;
  return Array.from({ length: count }, (_, i) => ({
    visitor,
    ts: new Date(start + i * gapMinutes * MIN),
    path: `/secret-path-${i}`,
    referrer: "tracked-site.example",
  }));
}

async function world() {
  const ctx = makeApp(sql);
  const ada = await signIn(ctx.app, ctx.oidc, { sub: "ada", name: "Ada Lovelace" });
  const bob = await signIn(ctx.app, ctx.oidc, { sub: "bob", name: "Bob Builder" });
  const cy = await signIn(ctx.app, ctx.oidc, { sub: "cy", name: "Cy Young" });
  const adaSite = await createProjectVia(ada, "ada-secret-project", true);
  const adaPrivate = await createProjectVia(ada, "ada-private-project", false);
  const bobSite = await createProjectVia(bob, "bob-secret-project", true);
  // Ada: 6 + 4 page visits over two projects. Bob: 30 page visits in 3 long sessions.
  await seedEvents(sql, adaSite, visits("v1", 6));
  await seedEvents(sql, adaPrivate, [...visits("v1", 2), ...visits("v2", 2)]);
  await seedEvents(sql, bobSite, [
    ...visits("b1", 10, 1),
    ...visits("b2", 10, 1),
    ...visits("b3", 10, 1),
  ]);
  return { ...ctx, ada, bob, cy };
}

const idOf = async (sub: string) =>
  (await sql<{ id: string }[]>`select id from users where oauth_sub = ${sub}`)[0]!.id;

describe("leaderboard totals", () => {
  it("adds up each account's projects and counts visitors per project", async () => {
    await world();
    const totals = await computeTotals(sql);
    const byUser = new Map(totals.map((t) => [t.userId, t]));
    expect(byUser.get(await idOf("ada"))).toMatchObject({
      pageviews: 10,
      visitors: 3,
      sessions: 10,
    });
    expect(byUser.get(await idOf("bob"))).toMatchObject({
      pageviews: 30,
      visitors: 3,
      sessions: 3,
    });
    expect(byUser.has(await idOf("cy"))).toBe(false);
  });

  it("leaves out events older than the window", async () => {
    const ctx = makeApp(sql);
    const old = await signIn(ctx.app, ctx.oidc, { sub: "old" });
    const site = await createProjectVia(old, "old-site");
    await seedEvents(sql, site, [{ visitor: "x", ts: new Date(Date.now() - 40 * 86_400_000) }]);
    expect(await computeTotals(sql)).toEqual([]);
  });
});

describe("boards", () => {
  it("ranks by each measure, with a session minimum for engagement", async () => {
    await world();
    const boards = await buildBoards(sql, await computeTotals(sql), null);
    const pageviews = boards.find((b) => b.key === "pageviews")!;
    expect(pageviews.rows.map((r) => [r.rank, r.name, r.value])).toEqual([
      [1, "Bob", 30],
      [2, "Ada", 10],
    ]);
    // Three visitors each: a tie shares first place.
    expect(boards.find((b) => b.key === "visitors")!.rows.map((r) => r.rank)).toEqual([1, 1]);
    // Neither has the 20 sessions needed to qualify.
    expect(boards.find((b) => b.key === "engagement")!.rows).toEqual([]);
  });

  it("publishes a first name only", () => {
    expect(publicName("  Ada   Lovelace ")).toBe("Ada");
    expect(publicName("")).toBe("Hack Clubber");
  });

  it("gives the viewer their own row when they are outside the top", async () => {
    await world();
    const boards = await buildBoards(sql, await computeTotals(sql), await idOf("ada"), 1);
    const board = boards.find((b) => b.key === "pageviews")!;
    expect(board.rows).toHaveLength(1);
    expect(board.you).toMatchObject({ rank: 2, value: 10, name: "Ada", isYou: true });
  });
});

describe("leaderboard page", () => {
  it("is public and never shows project names, sites, paths, emails or last names", async () => {
    const { app } = await world();
    for (const path of ["/leaderboard", "/"]) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("Bob");
      expect(html).toContain("Ada");
      for (const secret of [
        "secret-project",
        "private-project",
        "tracked-site.example",
        "secret-path",
        "@x.test",
        "Lovelace",
        "Builder",
      ]) {
        expect(html, `${path} leaks ${secret}`).not.toContain(secret);
      }
    }
  });

  it("anonymous mode hides the name but keeps the place and number", async () => {
    const { app, bob, ada } = await world();
    const set = await bob.post("/leaderboard/anonymous", { anonymous: "on" });
    expect(set.status).toBe(302);

    const publicHtml = await (await app.request("/leaderboard")).text();
    expect(publicHtml).not.toContain("Bob");
    expect(publicHtml).toContain("Anonymous");
    expect(publicHtml).toContain(">30<");

    const boards = await buildBoards(sql, await computeTotals(sql), null);
    expect(boards.find((b) => b.key === "pageviews")!.rows[0]).toEqual({
      rank: 1,
      value: 30,
      name: null,
      isYou: false,
    });

    // Bob sees his own row marked; Ada does not see Bob's name either.
    expect(await (await bob.get("/leaderboard")).text()).toContain("Anonymous (you)");
    expect(await (await ada.get("/leaderboard")).text()).not.toContain("Bob");

    await bob.post("/leaderboard/anonymous", {});
    expect(await (await app.request("/leaderboard")).text()).toContain("Bob");
  });

  it("refuses to change anonymous mode without a session or from another site", async () => {
    const { app, bob } = await world();
    const anon = await app.request("/leaderboard/anonymous", { method: "POST" });
    expect(anon.status).toBe(302);
    expect(anon.headers.get("location")).toBe("/auth/login");
    const cross = await bob.post(
      "/leaderboard/anonymous",
      { anonymous: "on" },
      "https://evil.test",
    );
    expect(cross.status).toBe(403);
    expect(await (await app.request("/leaderboard")).text()).toContain("Bob");
  });
});
