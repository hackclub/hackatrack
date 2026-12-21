import { createHash } from "node:crypto";
import type { Sql } from "../db.ts";
import type { Claims } from "./oidc.ts";
import { randomToken } from "./oidc.ts";

export const SESSION_COOKIE = "sid";
export const SESSION_DAYS = 30;
export const TOKEN_PREFIX = "pat_";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export type UserRow = {
  id: string;
  /** The Hack Club Auth subject identifier this account signs in with. */
  sub: string;
  email: string;
  name: string;
  slackId: string | null;
};

/** Creates the account on first sign-in; afterwards refreshes email, name and Slack ID. */
export async function upsertUser(sql: Sql, claims: Claims): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into users (oauth_sub, email, name, slack_id)
    values (${claims.sub}, ${claims.email}, ${claims.name}, ${claims.slackId})
    on conflict (oauth_sub) do update
      set email = excluded.email, name = excluded.name, slack_id = excluded.slack_id
    returning id`;
  return row!.id;
}

/** Returns the cookie value. Only its hash is stored. */
export async function createSession(sql: Sql, userId: string): Promise<string> {
  const value = randomToken();
  await sql`insert into sessions (id, user_id, expires_at)
            values (${sha256(value)}, ${userId}, now() + ${`${SESSION_DAYS} days`}::interval)`;
  return value;
}

export async function deleteSession(sql: Sql, value: string): Promise<void> {
  await sql`delete from sessions where id = ${sha256(value)}`;
}

export async function userForSession(sql: Sql, value: string): Promise<UserRow | null> {
  const [row] = await sql<UserRow[]>`
    select u.id, u.oauth_sub as sub, u.email, u.name, u.slack_id as "slackId"
    from sessions s join users u on u.id = s.user_id
    where s.id = ${sha256(value)} and s.expires_at > now()`;
  return row ?? null;
}

export type TokenInfo = {
  id: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
};

/** Returns the token value, which is never retrievable again. */
export async function createToken(sql: Sql, userId: string, name: string): Promise<string> {
  const value = TOKEN_PREFIX + randomToken();
  await sql`insert into access_tokens (user_id, name, token_hash)
            values (${userId}, ${name}, ${sha256(value)})`;
  return value;
}

export async function listTokens(sql: Sql, userId: string): Promise<TokenInfo[]> {
  return sql<TokenInfo[]>`
    select id, name, created_at as "createdAt", last_used_at as "lastUsedAt"
    from access_tokens where user_id = ${userId} and revoked_at is null
    order by created_at desc, id desc`;
}

export async function revokeToken(sql: Sql, userId: string, tokenId: string): Promise<boolean> {
  if (!/^\d+$/.test(tokenId)) return false;
  const rows = await sql`
    update access_tokens set revoked_at = now()
    where id = ${tokenId} and user_id = ${userId} and revoked_at is null returning id`;
  return rows.length > 0;
}

/** Resolves a bearer token to its user and the token's own ID, and records the use. */
export async function userForToken(
  sql: Sql,
  value: string,
): Promise<(UserRow & { tokenId: string }) | null> {
  if (!value.startsWith(TOKEN_PREFIX)) return null;
  const [row] = await sql<(UserRow & { tokenId: string })[]>`
    with used as (
      update access_tokens set last_used_at = now()
      where token_hash = ${sha256(value)} and revoked_at is null
      returning id, user_id
    )
    select u.id, u.oauth_sub as sub, u.email, u.name, u.slack_id as "slackId",
           used.id::text as "tokenId"
    from used join users u on u.id = used.user_id`;
  return row ?? null;
}
