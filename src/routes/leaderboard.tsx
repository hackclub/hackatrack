import { Hono } from "hono";
import type { Deps } from "../app.ts";
import { authenticate, type Env, requireSession } from "../auth/viewer.ts";
import {
  buildBoards,
  hasConnectedProject,
  isAnonymous,
  setAnonymous,
  setShowsRevenue,
  showsRevenue,
} from "../leaderboard.ts";
import { LeaderboardPage } from "../views/pages.tsx";

/** The public leaderboard, and the signed-in control for anonymous mode. */
export function leaderboardRoutes(deps: Deps) {
  const { sql } = deps;
  const app = new Hono<Env>();

  app.get("/leaderboard", async (c) => {
    const viewer = c.req.header("authorization") ? null : await authenticate(deps, c);
    const enabled = deps.stripe !== null;
    const boards = await buildBoards(
      sql,
      await deps.leaderboard.get(),
      viewer?.id ?? null,
      10,
      enabled,
    );
    // The control is offered only to a member who has revenue to show.
    const offered = enabled && viewer !== null && (await hasConnectedProject(sql, viewer.id));
    // The page differs per viewer (their own row is marked), so it must not be shared by caches.
    c.header("cache-control", "private, no-store");
    return c.html(
      <LeaderboardPage
        viewer={viewer}
        boards={boards}
        anonymous={viewer ? await isAnonymous(sql, viewer.id) : false}
        revenue={offered && viewer ? await showsRevenue(sql, viewer.id) : undefined}
        saved={c.req.query("saved") === "1"}
      />,
    );
  });

  app.post("/leaderboard/anonymous", requireSession(deps), async (c) => {
    const body = await c.req.parseBody();
    const viewer = c.var.viewer;
    await setAnonymous(sql, viewer.id, body.anonymous === "on");
    // Only when the control was on the page, so saving anonymous mode alone changes nothing else.
    if (deps.stripe && body.revenue_offered === "1") {
      const shown = body.revenue === "on" && (await hasConnectedProject(sql, viewer.id));
      await setShowsRevenue(sql, viewer.id, shown);
      deps.leaderboard.clear();
    }
    return c.redirect("/leaderboard?saved=1");
  });

  return app;
}
