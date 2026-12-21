import { randomToken } from "./auth/oidc.ts";
import type { Viewer } from "./auth/viewer.ts";
import type { Sql } from "./db.ts";

export const YSWS_NOTICE = "Sharing is mandatory if you use these metrics for a YSWS program.";
export const WRITE_KEY_PREFIX = "pk_";

export type Project = {
  id: string;
  ownerId: string;
  name: string;
  shared: boolean;
  writeKey: string;
  allowedOrigins: string[];
  createdAt: Date;
  ownerName: string;
  ownerEmail: string;
  /** The owner's Hack Club Auth ID. */
  ownerSub: string;
};

declare const visibleBrand: unique symbol;
declare const ownedBrand: unique symbol;

/**
 * A project the viewer has been checked against. Report, export and MCP code accept
 * only this type, so data cannot be read without going through resolveProject.
 */
export type VisibleProject = Project & { readonly [visibleBrand]: true };
/** A project the viewer owns. Mutations accept only this type, which keeps admin access read-only. */
export type OwnedProject = VisibleProject & { readonly [ownedBrand]: true };

export class ProjectError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const columns = (sql: Sql) => sql`
  p.id, p.owner_id as "ownerId", p.name, p.shared, p.write_key as "writeKey",
  p.allowed_origins as "allowedOrigins", p.created_at as "createdAt",
  u.name as "ownerName", u.email as "ownerEmail", u.oauth_sub as "ownerSub"`;

/**
 * The single visibility rule: the owner, or an admin when the project is shared.
 * Returns null both for a missing project and for one the viewer may not see.
 */
export async function resolveProject(
  sql: Sql,
  viewer: Viewer,
  projectId: string,
): Promise<VisibleProject | null> {
  if (!UUID.test(projectId)) return null;
  const [row] = await sql<VisibleProject[]>`
    select ${columns(sql)} from projects p join users u on u.id = p.owner_id
    where p.id = ${projectId}
      and (p.owner_id = ${viewer.id} or (${viewer.isAdmin} and p.shared))`;
  return row ?? null;
}

/** For changes: only the owner, whatever the viewer's role. */
export async function resolveOwnedProject(
  sql: Sql,
  viewer: Viewer,
  projectId: string,
): Promise<OwnedProject | null> {
  if (!UUID.test(projectId)) return null;
  const [row] = await sql<OwnedProject[]>`
    select ${columns(sql)} from projects p join users u on u.id = p.owner_id
    where p.id = ${projectId} and p.owner_id = ${viewer.id}`;
  return row ?? null;
}

export function listOwnProjects(sql: Sql, viewer: Viewer): Promise<VisibleProject[]> {
  return sql<VisibleProject[]>`
    select ${columns(sql)} from projects p join users u on u.id = p.owner_id
    where p.owner_id = ${viewer.id} order by p.name`;
}

/** Everything the viewer may see: their own projects, plus shared ones for admins. */
export function listVisibleProjects(sql: Sql, viewer: Viewer): Promise<VisibleProject[]> {
  return sql<VisibleProject[]>`
    select ${columns(sql)} from projects p join users u on u.id = p.owner_id
    where p.owner_id = ${viewer.id} or (${viewer.isAdmin} and p.shared)
    order by (p.owner_id = ${viewer.id}) desc, p.name, p.created_at`;
}

/**
 * One user's projects, as far as the viewer may see them: all of them for that user
 * themselves, the shared ones for an admin, none for anyone else. `ownerSub` only narrows
 * the list. Who the viewer is comes from their credential, never from here.
 */
export function listProjectsOf(
  sql: Sql,
  viewer: Viewer,
  ownerSub: string,
): Promise<VisibleProject[]> {
  return sql<VisibleProject[]>`
    select ${columns(sql)} from projects p join users u on u.id = p.owner_id
    where u.oauth_sub = ${ownerSub}
      and (p.owner_id = ${viewer.id} or (${viewer.isAdmin} and p.shared))
    order by p.name, p.created_at`;
}

export function validateName(input: string): string {
  const name = input.trim();
  if (!name) throw new ProjectError("Give the project a name.");
  if (name.length > 64) throw new ProjectError("Project names can be at most 64 characters.");
  return name;
}

/** Accepts one origin per line or comma-separated; returns normalised unique origins. */
export function parseOrigins(input: string): string[] {
  const out = new Set<string>();
  for (const raw of input.split(/[\s,]+/)) {
    if (!raw) continue;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new ProjectError(`"${raw}" is not a valid origin. Use a form like https://example.com`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new ProjectError(`"${raw}" must start with http:// or https://`);
    }
    out.add(url.origin);
  }
  return [...out];
}

const newWriteKey = () => WRITE_KEY_PREFIX + randomToken(18);

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

const NAME_TAKEN = "You already have a project with that name.";

export async function createProject(
  sql: Sql,
  viewer: Viewer,
  input: { name: string; shared: boolean },
): Promise<string> {
  const name = validateName(input.name);
  try {
    const [row] = await sql<{ id: string }[]>`
      insert into projects (owner_id, name, shared, write_key)
      values (${viewer.id}, ${name}, ${input.shared}, ${newWriteKey()}) returning id`;
    return row!.id;
  } catch (err) {
    if (isUniqueViolation(err)) throw new ProjectError(NAME_TAKEN);
    throw err;
  }
}

export async function updateProject(
  sql: Sql,
  project: OwnedProject,
  input: { name: string; shared: boolean; allowedOrigins: string },
): Promise<void> {
  const name = validateName(input.name);
  const origins = parseOrigins(input.allowedOrigins);
  try {
    await sql`update projects
              set name = ${name}, shared = ${input.shared}, allowed_origins = ${origins}
              where id = ${project.id}`;
  } catch (err) {
    if (isUniqueViolation(err)) throw new ProjectError(NAME_TAKEN);
    throw err;
  }
}

export async function rotateWriteKey(sql: Sql, project: OwnedProject): Promise<string> {
  const key = newWriteKey();
  await sql`update projects set write_key = ${key} where id = ${project.id}`;
  return key;
}

/** Permanently removes the project and all of its events. */
export async function deleteProject(
  sql: Sql,
  project: OwnedProject,
  confirmation: string,
): Promise<void> {
  if (confirmation !== project.name) {
    throw new ProjectError("The name you typed does not match. Nothing was deleted.");
  }
  await sql.begin(async (tx) => {
    await tx`delete from events where project_id = ${project.id}`;
    await tx`delete from projects where id = ${project.id}`;
  });
}
