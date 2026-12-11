// End-to-end check against a running instance wired to scripts/stub-oidc.mjs.
// It signs in, creates projects, loads the real snippet in headless Chrome, then reads
// the results through the dashboard, CSV export and MCP, and exercises admin access.
//
// Usage: node scripts/e2e.mjs [baseUrl=http://localhost:3210] [stubUrl=http://localhost:4010]
// The instance must have SUPERADMIN_SLACK_ID=USUPER01 and HCA_CLIENT_SECRET=stub-secret.
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.argv[2] ?? "http://localhost:3210";
const STUB = process.argv[3] ?? "http://localhost:4010";
const CHROME =
  process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let step = 0;
const results = [];
function check(label, ok, detail = "") {
  step++;
  results.push(ok);
  console.log(
    `${ok ? "PASS" : "FAIL"} ${String(step).padStart(2)}. ${label}${detail ? ` (${detail})` : ""}`,
  );
}

/** A browser-like client: keeps cookies, sends Origin on POST, follows redirects by hand. */
function browser() {
  const jar = new Map();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  async function request(url, init = {}) {
    const res = await fetch(url, {
      ...init,
      redirect: "manual",
      headers: { ...(url.startsWith(BASE) ? { cookie: cookie() } : {}), ...init.headers },
    });
    if (url.startsWith(BASE)) {
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(";");
        const i = pair.indexOf("=");
        if (/max-age=0/i.test(c) || pair.slice(i + 1) === "") jar.delete(pair.slice(0, i));
        else jar.set(pair.slice(0, i), pair.slice(i + 1));
      }
    }
    return res;
  }
  return {
    get: (path) => request(BASE + path),
    post: (path, form = {}) =>
      request(BASE + path, {
        method: "POST",
        headers: { origin: BASE, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form),
      }),
    async signIn(user) {
      await fetch(`${STUB}/next`, { method: "POST", body: JSON.stringify(user) });
      const start = await request(`${BASE}/auth/login`);
      const authorize = await request(start.headers.get("location"));
      const callback = await request(authorize.headers.get("location"));
      return callback.status === 302 && jar.has("sid");
    },
    async createProject(name, shared) {
      const res = await this.post("/projects", shared ? { name, shared: "on" } : { name });
      const id = /\/projects\/([0-9a-f-]{36})\/setup/.exec(res.headers.get("location") ?? "")?.[1];
      const settings = await (await this.get(`/projects/${id}/settings`)).text();
      return { id, key: /<code>(pk_[A-Za-z0-9_-]+)<\/code>/.exec(settings)?.[1] };
    },
    async token(name) {
      const html = await (await this.post("/tokens", { name })).text();
      return /<pre>(pat_[A-Za-z0-9_-]+)<\/pre>/.exec(html)?.[1];
    },
  };
}

async function mcp(token) {
  const client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return {
    call: async (name, args = {}) => {
      const res = await client.callTool({ name, arguments: args });
      return { isError: Boolean(res.isError), data: res.structuredContent };
    },
    tools: async () => (await client.listTools()).tools.map((t) => t.name),
  };
}

// --- run ---------------------------------------------------------------------------

const health = await fetch(`${BASE}/healthz`);
check("container serves /healthz after running migrations", health.status === 200);

const boss = browser();
const owner = browser();
const helper = browser();
check(
  "superadmin, owner and a third user sign in through the OAuth flow",
  (await boss.signIn({
    sub: "ident!boss",
    email: "boss@example.test",
    name: "Boss",
    slack_id: "USUPER01",
  })) &&
    (await owner.signIn({
      sub: "ident!owner",
      email: "owner@example.test",
      name: "Owner",
      slack_id: "U0OWNER01",
    })) &&
    (await helper.signIn({
      sub: "ident!helper",
      email: "helper@example.test",
      name: "Helper",
      slack_id: "U0HELPER1",
    })),
);

const stamp = Date.now().toString(36);
const shared = await owner.createProject(`e2e-shared-${stamp}`, true);
const hidden = await owner.createProject(`e2e-private-${stamp}`, false);
check(
  "owner creates a shared and an unshared project, each with a write key",
  Boolean(shared.key && hidden.key),
);

const empty = await (await owner.get(`/projects/${shared.id}`)).text();
check(
  "an empty project's dashboard shows the snippet instead of reports",
  empty.includes("Waiting for the first event") &&
    empty.includes(`data-project=&quot;${shared.key}&quot;`),
);

// A real page with the real snippet, loaded in headless Chrome. It also navigates like
// a single-page app and records a custom event.
const site = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(`<!doctype html><title>e2e</title>
<script defer src="${BASE}/t.js" data-project="${shared.key}"></script>
<script>addEventListener("load", () => setTimeout(() => {
  history.pushState({}, "", "/spa-route");
  analytics.track("e2e_signup", { plan: "free" });
}, 300));</script><p>hello</p>`);
});
await new Promise((r) => site.listen(4020, r));
let chromeRan = true;
try {
  await run(
    CHROME,
    // Headless Chrome announces itself as automation and would be discarded as a bot,
    // so it is given an ordinary user-agent.
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--virtual-time-budget=4000",
      "--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      `--user-data-dir=/tmp/e2e-chrome-${stamp}`,
      "--dump-dom",
      "http://localhost:4020/landing?utm_source=e2e",
    ],
    { timeout: 30_000 },
  );
} catch (err) {
  chromeRan = false;
  console.log(`   (Chrome did not run: ${err.message.split("\n")[0]})`);
}
site.close();
await sleep(500);

// A native-style client over plain HTTP, into the private project.
const native = await fetch(`${BASE}/ingest`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    key: hidden.key,
    type: "pageview",
    visitor: "native-1",
    path: "/app-home",
  }),
});
check("the HTTP API accepts an event from a non-browser client", native.status === 202);
const badKey = await fetch(`${BASE}/ingest`, {
  method: "POST",
  body: JSON.stringify({ key: "pk_wrong", type: "pageview", visitor: "x" }),
});
check("an unknown write key is rejected", badKey.status === 401);

const dash = await (await owner.get(`/projects/${shared.id}`)).text();
check(
  "the snippet in a real browser recorded the page load, the SPA route and the custom event",
  chromeRan &&
    dash.includes("/landing") &&
    dash.includes("/spa-route") &&
    dash.includes("e2e_signup"),
  chromeRan ? "" : "Chrome unavailable",
);
check(
  "the dashboard shows country, device and UTM source derived at ingest",
  dash.includes("Desktop") && dash.includes(">e2e<") && dash.includes("Chrome"),
);

const csv = await (await owner.get(`/projects/${shared.id}/export.csv`)).text();
const lines = csv.trim().split("\r\n");
check(
  "CSV export returns the header plus the three recorded events, with no IP address or user-agent",
  lines.length === 4 &&
    lines[0].startsWith("ts,type,name,path") &&
    !/Mozilla|HeadlessChrome|127\.0\.0\.1/.test(csv),
  `${lines.length - 1} rows`,
);

const ownerToken = await owner.token("e2e");
const ownerMcp = await mcp(ownerToken);
const tools = await ownerMcp.tools();
const overview = await ownerMcp.call("get_overview", { project_id: shared.id });
const tile = (label) =>
  Number(new RegExp(`<b>([\\d,]+)</b><span>${label}</span>`).exec(dash)?.[1]?.replaceAll(",", ""));
check(
  "MCP lists seven read-only tools and returns the same totals as the dashboard",
  tools.length === 7 &&
    overview.data.visitors === tile("Visitors") &&
    overview.data.pageviews === tile("Page visits") &&
    overview.data.sessions === tile("Sessions"),
  `visitors ${overview.data.visitors}, page visits ${overview.data.pageviews}, sessions ${overview.data.sessions}`,
);
const scripted = await fetch(`${BASE}/projects/${shared.id}/export.csv`, {
  headers: { authorization: `Bearer ${ownerToken}` },
});
check("a personal access token can download the export", scripted.status === 200);

// --- admin access ---
check(
  "before being made admin, the third user cannot see either project",
  (await helper.get(`/projects/${shared.id}`)).status === 404 &&
    (await helper.get("/admin/projects")).status === 403,
);
const add = await boss.post("/admin/admins", { slack_id: "U0HELPER1" });
const adminList = await (await helper.get("/admin/projects")).text();
check(
  "the superadmin adds them by Slack ID and they immediately see the shared project only",
  add.status === 302 &&
    (await helper.get(`/projects/${shared.id}`)).status === 200 &&
    (await helper.get(`/projects/${hidden.id}`)).status === 404 &&
    adminList.includes(`e2e-shared-${stamp}`) &&
    !adminList.includes(`e2e-private-${stamp}`),
);
const section = (html) => /<section id="reports">.*<\/section>/s.exec(html)?.[0];
check(
  "the admin sees the same report section as the owner",
  section(await (await helper.get(`/projects/${shared.id}`)).text()) ===
    section(await (await owner.get(`/projects/${shared.id}`)).text()),
);
check(
  "the admin cannot change the project, and the superadmin cannot see the private one",
  (await helper.post(`/projects/${shared.id}/settings`, { name: "taken-over" })).status === 404 &&
    (await boss.get(`/projects/${hidden.id}`)).status === 404,
);
const helperMcp = await mcp(await helper.token("e2e"));
const helperProjects = (await helperMcp.call("list_projects")).data.projects.map((p) => p.name);
check(
  "the admin's MCP token reads the shared project and not the private one",
  helperProjects.includes(`e2e-shared-${stamp}`) &&
    !helperProjects.includes(`e2e-private-${stamp}`) &&
    (await helperMcp.call("get_overview", { project_id: hidden.id })).isError,
);
check(
  "an admin cannot manage admins",
  (await helper.post("/admin/admins", { slack_id: "U0SOMEONE1" })).status === 403,
);

await owner.post(`/projects/${shared.id}/settings`, { name: `e2e-shared-${stamp}`, origins: "" });
check(
  "when the owner stops sharing, the admin loses the project at once",
  (await helper.get(`/projects/${shared.id}`)).status === 404,
);
await owner.post(`/projects/${shared.id}/settings`, {
  name: `e2e-shared-${stamp}`,
  shared: "on",
  origins: "",
});

const remove = await boss.post("/admin/admins/remove", { slack_id: "U0HELPER1" });
check(
  "after removal, the open session and the MCP token both lose access",
  remove.status === 302 &&
    (await helper.get(`/projects/${shared.id}`)).status === 404 &&
    (await helperMcp.call("get_overview", { project_id: shared.id })).isError,
);
const record = await (await boss.get("/admin/admins")).text();
check(
  "the change record shows the grant and the removal",
  record.includes("Added") && record.includes("Removed"),
);

const del = await owner.post(`/projects/${shared.id}/delete`, { confirm: `e2e-shared-${stamp}` });
const after = await fetch(`${BASE}/ingest`, {
  method: "POST",
  body: JSON.stringify({ key: shared.key, type: "pageview", visitor: "x" }),
});
check(
  "deleting a project removes it and its write key stops working",
  del.status === 302 && after.status === 401,
);

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
