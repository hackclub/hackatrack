import { createHash, randomBytes } from "node:crypto";
import type { Config } from "../config.ts";

/** Scopes needed for the four fields we store. See docs/auth.md. */
export const SCOPES = "openid profile email slack_id";

export type Claims = {
  sub: string;
  email: string;
  name: string;
  slackId: string | null;
};

export type OidcClient = {
  authUrl(state: string, codeChallenge: string): Promise<string>;
  exchange(code: string, codeVerifier: string): Promise<Claims>;
};

export class OidcError extends Error {}

type Discovery = {
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
};

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function createOidcClient(config: Config, fetchImpl: typeof fetch = fetch): OidcClient {
  const redirectUri = `${config.baseUrl}/auth/callback`;
  let discovery: Promise<Discovery> | undefined;

  function discover(): Promise<Discovery> {
    discovery ??= (async () => {
      const res = await fetchImpl(`${config.hcaIssuer}/.well-known/openid-configuration`);
      if (!res.ok) throw new OidcError(`discovery failed with status ${res.status}`);
      return (await res.json()) as Discovery;
    })().catch((err) => {
      discovery = undefined; // retry on the next sign-in instead of caching the failure
      throw err;
    });
    return discovery;
  }

  return {
    async authUrl(state, codeChallenge) {
      const d = await discover();
      const url = new URL(d.authorization_endpoint);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: config.hcaClientId,
        redirect_uri: redirectUri,
        scope: SCOPES,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      }).toString();
      return url.toString();
    },

    async exchange(code, codeVerifier) {
      const d = await discover();
      const tokenRes = await fetchImpl(d.token_endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: config.hcaClientId,
          client_secret: config.hcaClientSecret,
          code_verifier: codeVerifier,
        }),
      });
      if (!tokenRes.ok) throw new OidcError(`token exchange failed with status ${tokenRes.status}`);
      const token = (await tokenRes.json()) as { access_token?: string };
      if (!token.access_token) throw new OidcError("token response had no access_token");

      const infoRes = await fetchImpl(d.userinfo_endpoint, {
        headers: { authorization: `Bearer ${token.access_token}`, accept: "application/json" },
      });
      if (!infoRes.ok) throw new OidcError(`userinfo failed with status ${infoRes.status}`);
      const info = (await infoRes.json()) as Record<string, unknown>;

      const sub = typeof info.sub === "string" ? info.sub : "";
      const email = typeof info.email === "string" ? info.email : "";
      if (!sub || !email) throw new OidcError("identity provider returned no subject or email");
      return {
        sub,
        email,
        name: typeof info.name === "string" ? info.name : "",
        slackId: typeof info.slack_id === "string" && info.slack_id ? info.slack_id : null,
      };
    },
  };
}
