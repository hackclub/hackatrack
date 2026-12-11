import { Hono } from "hono";
import type { Deps } from "../app.ts";
import { authenticate, type Env, requireSession } from "../auth/viewer.ts";
import { buildBoards, isAnonymous, setAnonymous } from "../leaderboard.ts";
import { LeaderboardPage } from "../views/pages.tsx";

/** The public leaderboard, and the signed-in control for anonymous mode. */
export function leaderboardRoutes(deps: Deps) {
  const { sql } = deps;
  const app = new Hono<Env>();

  app.get("/leaderboard", async (c) => {
    const viewer = c.req.header("authorization") ? null : await authenticate(deps, c);
    const boards = await buildBoards(sql, await deps.leaderboard.get(), viewer?.id ?? null);
    // The page differs per viewer (their own row is marked), so it must not be shared by caches.
    c.header("cache-control", "private, no-store");
    return c.html(
      <LeaderboardPage
        viewer={viewer}
        boards={boards}
        anonymous={viewer ? await isAnonymous(sql, viewer.id) : false}
        saved={c.req.query("saved") === "1"}
      />,
    );
  });

  app.post("/leaderboard/anonymous", requireSession(deps), async (c) => {
    const body = await c.req.parseBody();
    await setAnonymous(sql, c.var.viewer.id, body.anonymous === "on");
    return c.redirect("/leaderboard?saved=1");
  });

  return app;
}
