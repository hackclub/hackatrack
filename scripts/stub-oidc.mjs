// A stand-in for Hack Club Auth, for local end-to-end runs only. Never deploy it.
// Every authorize request signs in the user last set with POST /next.
// Usage: node scripts/stub-oidc.mjs [port=4010]
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 4010);
const issuer = `http://localhost:${port}`;

/** Who the next authorize request signs in. Set with POST /next {sub,email,name,slack_id}. */
let next = {
  sub: "ident!owner",
  email: "owner@example.test",
  name: "Owner",
  slack_id: "U0OWNER01",
};
const codes = new Map();
const tokens = new Map();

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const read = async (req) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
};

createServer(async (req, res) => {
  const url = new URL(req.url, issuer);
  if (url.pathname === "/.well-known/openid-configuration") {
    return json(res, 200, {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      // The service calls these two from inside its container.
      token_endpoint: `${process.env.STUB_INTERNAL_URL ?? issuer}/oauth/token`,
      userinfo_endpoint: `${process.env.STUB_INTERNAL_URL ?? issuer}/oauth/userinfo`,
    });
  }
  if (url.pathname === "/next" && req.method === "POST") {
    next = JSON.parse(await read(req));
    return json(res, 200, { ok: true });
  }
  if (url.pathname === "/oauth/authorize") {
    const code = crypto.randomUUID();
    codes.set(code, { user: next, challenge: url.searchParams.get("code_challenge") });
    const back = new URL(url.searchParams.get("redirect_uri"));
    back.searchParams.set("code", code);
    back.searchParams.set("state", url.searchParams.get("state"));
    res.writeHead(302, { location: back.toString() });
    return res.end();
  }
  if (url.pathname === "/oauth/token" && req.method === "POST") {
    const form = new URLSearchParams(await read(req));
    const grant = codes.get(form.get("code"));
    codes.delete(form.get("code"));
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(form.get("code_verifier") ?? ""),
    );
    const challenge = Buffer.from(digest).toString("base64url");
    if (!grant || form.get("client_secret") !== "stub-secret" || challenge !== grant.challenge) {
      return json(res, 400, { error: "invalid_grant" });
    }
    const token = crypto.randomUUID();
    tokens.set(token, grant.user);
    return json(res, 200, { access_token: token, token_type: "Bearer" });
  }
  if (url.pathname === "/oauth/userinfo") {
    const user = tokens.get((req.headers.authorization ?? "").replace(/^Bearer /, ""));
    return user ? json(res, 200, user) : json(res, 401, { error: "invalid_token" });
  }
  json(res, 404, { error: "not found" });
}).listen(port, () => console.log(`stub OIDC provider on ${issuer}`));
