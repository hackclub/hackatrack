import { Hono } from "hono";
import { buildOpenApi } from "../api/openapi.ts";
import type { Deps } from "../app.ts";
import { authenticate } from "../auth/viewer.ts";
import { ApiDocsPage } from "../views/api-docs.tsx";

/** Public documentation pages. */
export function docsRoutes(deps: Deps) {
  const { config } = deps;
  const app = new Hono();
  // The same description the API serves as openapi.json, so the page cannot disagree with it.
  const document = buildOpenApi(config.baseUrl, config.apiRateLimitPerMinute);

  app.get("/docs/api", async (c) => {
    // Signed-in readers keep their navigation. A token is not a way into pages.
    const viewer = c.req.header("authorization") ? null : await authenticate(deps, c);
    return c.html(
      <ApiDocsPage
        viewer={viewer}
        baseUrl={config.baseUrl}
        rateLimitPerMinute={config.apiRateLimitPerMinute}
        document={document}
      />,
    );
  });

  return app;
}
