import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Deps } from "../app.ts";
import {
  createSession,
  deleteSession,
  SESSION_COOKIE,
  SESSION_DAYS,
  upsertUser,
} from "../auth/credentials.ts";
import { pkceChallenge, randomToken } from "../auth/oidc.ts";
import { Landing } from "../views/pages.tsx";

const STATE_COOKIE = "oauth_state";

export function authRoutes(deps: Deps) {
  const app = new Hono();
  const secure = deps.config.baseUrl.startsWith("https://");
  const origin = new URL(deps.config.baseUrl).origin;
  const cookieBase = { httpOnly: true, secure, sameSite: "Lax" as const };

  const failed = (c: Parameters<typeof deleteCookie>[0], message: string) => {
    deleteCookie(c, STATE_COOKIE, { path: "/auth" });
    return c.html(<Landing baseUrl={deps.config.baseUrl} error={message} />, 400);
  };

  app.get("/login", async (c) => {
    const state = randomToken();
    const verifier = randomToken();
    setCookie(c, STATE_COOKIE, `${state}.${verifier}`, {
      ...cookieBase,
      path: "/auth",
      maxAge: 600,
    });
    try {
      return c.redirect(await deps.oidc.authUrl(state, pkceChallenge(verifier)));
    } catch (err) {
      console.error("sign-in start failed:", err);
      return failed(c, "Hack Club sign-in is unavailable right now. Try again in a moment.");
    }
  });

  app.get("/callback", async (c) => {
    const [state, verifier] = (getCookie(c, STATE_COOKIE) ?? "").split(".");
    const code = c.req.query("code");
    if (c.req.query("error")) return failed(c, "Sign-in was cancelled.");
    if (!state || !verifier || !code || c.req.query("state") !== state) {
      return failed(c, "Sign-in could not be verified. Please try again.");
    }
    let userId: string;
    try {
      userId = await upsertUser(deps.sql, await deps.oidc.exchange(code, verifier));
    } catch (err) {
      console.error("sign-in failed:", err);
      return failed(c, "Sign-in failed. Please try again.");
    }
    deleteCookie(c, STATE_COOKIE, { path: "/auth" });
    setCookie(c, SESSION_COOKIE, await createSession(deps.sql, userId), {
      ...cookieBase,
      path: "/",
      maxAge: SESSION_DAYS * 86400,
    });
    return c.redirect("/");
  });

  app.post("/logout", async (c) => {
    if (c.req.header("origin") !== origin) return c.text("Cross-site request refused.", 403);
    const sid = getCookie(c, SESSION_COOKIE);
    if (sid) await deleteSession(deps.sql, sid);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.redirect("/");
  });

  return app;
}
