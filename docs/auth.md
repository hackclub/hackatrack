# Hack Club Auth

Sign-in uses Hack Club Auth (`https://auth.hackclub.com`) as an OpenID Connect provider with the authorization-code flow.

**Status: not yet verified against a live token.** Everything below marked "from source" was read from the provider's public discovery document and the `hackclub/auth` repository on 2026-12-11. The section "To confirm with a real client" lists what still needs checking once an OAuth client is registered.

## What the service does

1. `GET /auth/login` redirects to the provider's authorization endpoint with `state` and a PKCE challenge.
2. `GET /auth/callback` checks `state`, exchanges the code at the token endpoint using the client secret and PKCE verifier, then calls the userinfo endpoint with the access token.
3. The account is created or updated, keyed on `sub`. Email, name and Slack ID are overwritten on every sign-in.

Stored per account: `sub`, `email`, `name`, `slack_id`. Nothing else from the provider is requested or kept, and its access and refresh tokens are discarded after sign-in.

## Scopes requested

`openid profile email slack_id`

| Scope | Claims it returns (from source) | Used for |
|---|---|---|
| `openid` | `sub` | Stable account key. Format looks like `ident!abc123` |
| `profile` | `name`, `given_name`, `family_name`, `nickname`, `updated_at` | `name` |
| `email` | `email`, `email_verified` | `email` |
| `slack_id` | `slack_id` | Admin and superadmin roles |

From the provider's Doorkeeper OpenID Connect initializer. The discovery document's `scopes_supported` lists only `openid`, `profile`, `phone`, `birthdate`, but the initializer defines claims for `email` and `slack_id` scopes and scope enforcement is not enabled in its config.

## Endpoints (from discovery)

- Discovery: `/.well-known/openid-configuration`
- Authorization: `/oauth/authorize`
- Token: `/oauth/token` (client authentication: `client_secret_basic` or `client_secret_post`; this service uses `client_secret_post`)
- Userinfo: `/oauth/userinfo`

PKCE: the provider's config has `force_pkce` disabled, so PKCE is optional. This service always sends an S256 challenge.

## Registering the client

1. Sign in at `https://auth.hackclub.com` and open Developer Apps.
2. Create an app with redirect URI `BASE_URL/auth/callback` (for local development, `http://localhost:3000/auth/callback`).
3. Request the scopes `openid profile email slack_id`.
4. Copy the client ID and secret into `HCA_CLIENT_ID` and `HCA_CLIENT_SECRET`.

New apps start as "community untrusted". The provider's docs indicate community apps may request `openid`, `profile`, `email`, `name`, `slack_id` and `verification_status`; other scopes are limited to HQ apps.

## To confirm with a real client

- [ ] The authorization redirect completes with the four scopes above (no scope is rejected for a community app).
- [ ] The userinfo response contains `sub`, `email`, `name` and `slack_id`. Record its exact shape here.
- [ ] `name` arrives under the `profile` scope. The provider's docs also mention a separate `name` scope that its code does not define; if `name` is missing, that is the first thing to try.
- [ ] The token endpoint accepts the PKCE `code_verifier`.
- [ ] What `slack_id` looks like for an account with no linked Slack (absent, null, or empty). The service treats all three as "no Slack ID".
- [ ] Whether `sub` is the same for one account across different registered OAuth clients. Sign the same account in through two clients and compare. The API addresses users by `sub` (see [api.md](api.md)), so a YSWS site can only use its own sign-in's `sub` if this holds. From source the format (`ident!...`) looks like one public ID per identity rather than a per-client value, but that has not been checked against two live clients. If it differs per client, the API needs another identifier (the fallback is the Slack ID) before programs are told about it.

If `slack_id` or `email` cannot be obtained, stop: admin designation depends on `slack_id` and accounts require `email`.
