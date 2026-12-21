import { Hono } from "hono";
import type { Deps } from "../app.ts";
import { createToken, listTokens, revokeToken } from "../auth/credentials.ts";
import {
  authenticate,
  type Env,
  requireAdmin,
  requireSession,
  requireSuperadmin,
} from "../auth/viewer.ts";
import { buildBoards } from "../leaderboard.ts";
import {
  createProject,
  deleteProject,
  listOwnProjects,
  listVisibleProjects,
  type OwnedProject,
  ProjectError,
  resolveOwnedProject,
  resolveProject,
  rotateWriteKey,
  updateProject,
} from "../projects.ts";
import { AdminError, addAdmin, listAdminChanges, listAdmins, removeAdmin } from "../roles.ts";
import { StripeConnectError, SYNC_DAYS } from "../stripe/service.ts";
import {
  AdminsPage,
  Landing,
  NewProject,
  NotFound,
  ProjectList,
  ProjectSettings,
  SetupPage,
  TokensPage,
} from "../views/pages.tsx";

type Body = Record<string, unknown>;
const field = (body: Body, name: string) => (typeof body[name] === "string" ? body[name] : "");

/** Session-authenticated HTML pages: projects, settings, tokens and admin screens. */
export function webRoutes(deps: Deps) {
  const { sql, config } = deps;
  const app = new Hono<Env>();
  const session = requireSession(deps);

  app.get("/", async (c) => {
    const viewer = c.req.header("authorization") ? null : await authenticate(deps, c);
    if (!viewer) {
      const boards = await buildBoards(
        sql,
        await deps.leaderboard.get(),
        null,
        5,
        deps.stripe !== null,
      );
      return c.html(<Landing baseUrl={config.baseUrl} boards={boards} />);
    }
    const projects = await listOwnProjects(sql, viewer);
    return c.html(<ProjectList viewer={viewer} projects={projects} title="Your projects" />);
  });

  // --- projects ---------------------------------------------------------------

  app.get("/projects/new", session, (c) => c.html(<NewProject viewer={c.var.viewer} />));

  app.post("/projects", session, async (c) => {
    const body = await c.req.parseBody();
    const name = field(body, "name");
    const shared = body.shared === "on";
    try {
      const id = await createProject(sql, c.var.viewer, { name, shared });
      return c.redirect(`/projects/${id}/setup`);
    } catch (err) {
      if (!(err instanceof ProjectError)) throw err;
      return c.html(
        <NewProject viewer={c.var.viewer} name={name} shared={shared} error={err.message} />,
        400,
      );
    }
  });

  app.get("/projects/:id/setup", session, async (c) => {
    const project = await resolveProject(sql, c.var.viewer, c.req.param("id"));
    if (!project) return c.html(<NotFound viewer={c.var.viewer} />, 404);
    return c.html(<SetupPage viewer={c.var.viewer} baseUrl={config.baseUrl} project={project} />);
  });

  type Viewer = Env["Variables"]["viewer"];
  type SettingsProps = {
    error?: string;
    saved?: boolean;
    stripe?: { error?: string; started?: boolean };
  };
  /** The settings page, with the Stripe section when verified revenue is configured. */
  const settingsPage = async (
    viewer: Viewer,
    project: OwnedProject,
    { stripe, ...props }: SettingsProps = {},
  ) => (
    <ProjectSettings
      viewer={viewer}
      project={project}
      stripe={
        deps.stripe
          ? { connection: await deps.stripe.connection(project.id), ...stripe }
          : undefined
      }
      {...props}
    />
  );

  app.get("/projects/:id/settings", session, async (c) => {
    const project = await resolveOwnedProject(sql, c.var.viewer, c.req.param("id"));
    if (!project) return c.html(<NotFound viewer={c.var.viewer} />, 404);
    return c.html(
      await settingsPage(c.var.viewer, project, {
        saved: c.req.query("saved") === "1",
        stripe: { started: c.req.query("stripe") === "started" },
      }),
    );
  });

  app.post("/projects/:id/settings", session, async (c) => {
    const project = await resolveOwnedProject(sql, c.var.viewer, c.req.param("id"));
    if (!project) return c.html(<NotFound viewer={c.var.viewer} />, 404);
    const body = await c.req.parseBody();
    try {
      await updateProject(sql, project, {
        name: field(body, "name"),
        shared: body.shared === "on",
        allowedOrigins: field(body, "origins"),
      });
      deps.writeKeys.clear();
      return c.redirect(`/projects/${project.id}/settings?saved=1`);
    } catch (err) {
      if (!(err instanceof ProjectError)) throw err;
      return c.html(await settingsPage(c.var.viewer, project, { error: err.message }), 400);
    }
  });

  app.post("/projects/:id/rotate-key", session, async (c) => {
    const project = await resolveOwnedProject(sql, c.var.viewer, c.req.param("id"));
    if (!project) return c.html(<NotFound viewer={c.var.viewer} />, 404);
    await rotateWriteKey(sql, project);
    deps.writeKeys.clear();
    return c.redirect(`/projects/${project.id}/settings?saved=1`);
  });

  app.post("/projects/:id/delete", session, async (c) => {
    const project = await resolveOwnedProject(sql, c.var.viewer, c.req.param("id"));
    if (!project) return c.html(<NotFound viewer={c.var.viewer} />, 404);
    const body = await c.req.parseBody();
    try {
      await deleteProject(sql, project, field(body, "confirm"));
      deps.writeKeys.clear();
      return c.redirect("/");
    } catch (err) {
      if (!(err instanceof ProjectError)) throw err;
      return c.html(await settingsPage(c.var.viewer, project, { error: err.message }), 400);
    }
  });

  // --- stripe -----------------------------------------------------------------
  // Owner only, like every other change to a project. Absent when not configured.

  app.post("/projects/:id/stripe/:action{connect|disconnect|sync}", session, async (c) => {
    const stripe = deps.stripe;
    const project = stripe && (await resolveOwnedProject(sql, c.var.viewer, c.req.param("id")));
    if (!stripe || !project) return c.html(<NotFound viewer={c.var.viewer} />, 404);
    const back = `/projects/${project.id}/settings`;
    const action = c.req.param("action");
    if (action === "disconnect") {
      await stripe.disconnect(project);
      return c.redirect(`${back}#stripe`);
    }
    if (action === "sync") {
      const connection = await stripe.connection(project.id);
      if (!connection || connection.keyRejected) return c.redirect(`${back}#stripe`);
      stripe.start(project.id, SYNC_DAYS.manual);
      return c.redirect(`${back}?stripe=started#stripe`);
    }
    try {
      await stripe.connect(project, c.var.viewer.id, field(await c.req.parseBody(), "key"));
      return c.redirect(`${back}#stripe`);
    } catch (err) {
      if (!(err instanceof StripeConnectError)) throw err;
      // The key is never echoed back into the page.
      c.header("cache-control", "no-store");
      return c.html(
        await settingsPage(c.var.viewer, project, { stripe: { error: err.message } }),
        400,
      );
    }
  });

  // --- tokens -----------------------------------------------------------------

  app.get("/tokens", session, async (c) => {
    const tokens = await listTokens(sql, c.var.viewer.id);
    return c.html(<TokensPage viewer={c.var.viewer} baseUrl={config.baseUrl} tokens={tokens} />);
  });

  app.post("/tokens", session, async (c) => {
    const name = field(await c.req.parseBody(), "name")
      .trim()
      .slice(0, 64);
    const viewer = c.var.viewer;
    if (!name) {
      return c.html(
        <TokensPage
          viewer={viewer}
          baseUrl={config.baseUrl}
          tokens={await listTokens(sql, viewer.id)}
          error="Give the token a name."
        />,
        400,
      );
    }
    // Rendered directly rather than after a redirect, so the value appears exactly once.
    const value = await createToken(sql, viewer.id, name);
    c.header("cache-control", "no-store");
    return c.html(
      <TokensPage
        viewer={viewer}
        baseUrl={config.baseUrl}
        tokens={await listTokens(sql, viewer.id)}
        created={{ name, value }}
      />,
    );
  });

  app.post("/tokens/:id/revoke", session, async (c) => {
    await revokeToken(sql, c.var.viewer.id, c.req.param("id"));
    return c.redirect("/tokens");
  });

  // --- admin ------------------------------------------------------------------

  app.get("/admin/projects", session, requireAdmin, async (c) => {
    const projects = await listVisibleProjects(sql, c.var.viewer);
    return c.html(
      <ProjectList viewer={c.var.viewer} projects={projects} title="Shared projects" showOwner />,
    );
  });

  const adminsPage = async (viewer: Env["Variables"]["viewer"], error?: string) => (
    <AdminsPage
      viewer={viewer}
      superadminSlackId={config.superadminSlackId}
      admins={await listAdmins(sql)}
      changes={await listAdminChanges(sql)}
      error={error}
    />
  );

  app.get("/admin/admins", session, requireSuperadmin, async (c) =>
    c.html(await adminsPage(c.var.viewer)),
  );

  for (const [path, action] of [
    ["/admin/admins", addAdmin],
    ["/admin/admins/remove", removeAdmin],
  ] as const) {
    app.post(path, session, requireSuperadmin, async (c) => {
      const slackId = field(await c.req.parseBody(), "slack_id");
      try {
        await action(sql, config, c.var.viewer.id, slackId);
        return c.redirect("/admin/admins");
      } catch (err) {
        if (!(err instanceof AdminError)) throw err;
        return c.html(await adminsPage(c.var.viewer, err.message), 400);
      }
    });
  }

  return app;
}
