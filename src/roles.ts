import type { Config } from "./config.ts";
import type { Sql } from "./db.ts";

export type Role = "user" | "admin" | "superadmin";

export const SLACK_ID_PATTERN = /^[UW][A-Z0-9]{4,20}$/;

/**
 * Computed on every request and never stored in a session or token, so removing
 * an admin takes effect on their next request.
 */
export async function roleFor(sql: Sql, config: Config, slackId: string | null): Promise<Role> {
  if (!slackId) return "user";
  if (slackId === config.superadminSlackId) return "superadmin";
  const [row] = await sql`select 1 from admins where slack_id = ${slackId}`;
  return row ? "admin" : "user";
}

export class AdminError extends Error {}

export function normaliseSlackId(input: string): string {
  const id = input.trim().toUpperCase();
  if (!SLACK_ID_PATTERN.test(id)) {
    throw new AdminError("That does not look like a Slack ID. It should look like U0123ABCD.");
  }
  return id;
}

export async function addAdmin(sql: Sql, config: Config, actorId: string, input: string) {
  const slackId = normaliseSlackId(input);
  if (slackId === config.superadminSlackId) {
    throw new AdminError("The superadmin is set in configuration and cannot be added as an admin.");
  }
  await sql.begin(async (tx) => {
    const added = await tx`
      insert into admins (slack_id, added_by_user_id) values (${slackId}, ${actorId})
      on conflict do nothing returning slack_id`;
    if (!added.length) throw new AdminError("That Slack ID is already an admin.");
    await tx`insert into admin_changes (action, slack_id, actor_user_id)
             values ('add', ${slackId}, ${actorId})`;
  });
}

export async function removeAdmin(sql: Sql, config: Config, actorId: string, input: string) {
  const slackId = normaliseSlackId(input);
  if (slackId === config.superadminSlackId) {
    throw new AdminError("The superadmin is set in configuration and cannot be removed here.");
  }
  await sql.begin(async (tx) => {
    const removed = await tx`delete from admins where slack_id = ${slackId} returning slack_id`;
    if (!removed.length) throw new AdminError("That Slack ID is not an admin.");
    await tx`insert into admin_changes (action, slack_id, actor_user_id)
             values ('remove', ${slackId}, ${actorId})`;
  });
}

export type AdminEntry = {
  slackId: string;
  addedAt: Date;
  name: string | null;
  email: string | null;
};

/** Admins with the matching account's name and email, when that person has signed in. */
export function listAdmins(sql: Sql): Promise<AdminEntry[]> {
  return sql<AdminEntry[]>`
    select a.slack_id as "slackId", a.added_at as "addedAt", u.name, u.email
    from admins a
    left join lateral (
      select name, email from users where slack_id = a.slack_id order by id limit 1
    ) u on true
    order by a.added_at desc`;
}

export type AdminChange = {
  action: "add" | "remove";
  slackId: string;
  actorName: string;
  actorEmail: string;
  at: Date;
};

export function listAdminChanges(sql: Sql, limit = 100): Promise<AdminChange[]> {
  return sql<AdminChange[]>`
    select c.action, c.slack_id as "slackId", u.name as "actorName", u.email as "actorEmail", c.at
    from admin_changes c join users u on u.id = c.actor_user_id
    order by c.at desc, c.id desc limit ${limit}`;
}
