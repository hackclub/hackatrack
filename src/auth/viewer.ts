import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Deps } from "../app.ts";
import { type Role, roleFor } from "../roles.ts";
import { SESSION_COOKIE, type UserRow, userForSession, userForToken } from "./credentials.ts";

/** The authenticated requester. The same shape whether they came by session or token. */
export type Viewer = {
  id: string;
  /** The viewer's own Hack Club Auth ID. */
  sub: string;
  email: string;
  name: string;
  slackId: string | null;
  role: Role;
  /** True for admins and the superadmin. */
  isAdmin: boolean;
  via: "session" | "token";
  /** The access token's ID when the viewer came by token. Never the token itself. */
  tokenId?: string;
};

export type Env = { Variables: { viewer: Viewer } };

/**
 * The one place a credential becomes a viewer. A bearer header, when present, is
 * the only credential considered: an invalid token never falls back to a cookie.
 * To add OAuth for MCP later, add a third resolver here.
 */
export async function authenticate(deps: Deps, c: Context): Promise<Viewer | null> {
  let user: UserRow | null;
  let via: Viewer["via"];
  const header = c.req.header("authorization");
  if (header) {
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    user = match ? await userForToken(deps.sql, match[1]!) : null;
    via = "token";
  } else {
    const sid = getCookie(c, SESSION_COOKIE);
    user = sid ? await userForSession(deps.sql, sid) : null;
    via = "session";
  }
  if (!user) return null;
  const role = await roleFor(deps.sql, deps.config, user.slackId);
  return { ...user, role, isAdmin: role !== "user", via };
}

/** Dashboard pages: session only; unauthenticated requests go to sign-in. */
export function requireSession(deps: Deps): MiddlewareHandler<Env> {
  const origin = new URL(deps.config.baseUrl).origin;
  return async (c, next) => {
    const viewer = c.req.header("authorization") ? null : await authenticate(deps, c);
    if (!viewer) return c.redirect("/auth/login");
    // State-changing requests must come from our own pages.
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.req.header("origin") !== origin) {
      return c.text("Cross-site request refused.", 403);
    }
    c.set("viewer", viewer);
    await next();
  };
}

/** Script-facing routes: session or personal access token; 401 instead of a redirect. */
export function requireViewer(deps: Deps): MiddlewareHandler<Env> {
  return async (c, next) => {
    const viewer = await authenticate(deps, c);
    if (!viewer) {
      c.header("www-authenticate", 'Bearer realm="hack-a-track"');
      return c.json({ error: "unauthenticated" }, 401);
    }
    c.set("viewer", viewer);
    await next();
  };
}

export const requireAdmin: MiddlewareHandler<Env> = async (c, next) => {
  if (!c.var.viewer.isAdmin) return c.text("Admins only.", 403);
  await next();
};

export const requireSuperadmin: MiddlewareHandler<Env> = async (c, next) => {
  if (c.var.viewer.role !== "superadmin") return c.text("Superadmin only.", 403);
  await next();
};
