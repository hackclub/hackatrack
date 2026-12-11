import type { Sql } from "./db.ts";
import { SESSION_GAP_MINUTES } from "./reports.ts";

export const LEADERBOARD_DAYS = 30;
/** Accounts with fewer sessions than this are left off the engagement board. */
export const MIN_SESSIONS_FOR_ENGAGEMENT = 20;
const DAY_MS = 86_400_000;

/** One account's totals across every project it owns. Never leaves the server as is. */
export type Totals = { userId: string; pageviews: number; visitors: number; sessions: number };

/**
 * Totals per account for the last 30 days. Visitors are counted per project and
 * added up, because a visitor ID only means something within one site.
 */
export function computeTotals(sql: Sql, now = new Date()): Promise<Totals[]> {
  const from = new Date(now.getTime() - LEADERBOARD_DAYS * DAY_MS);
  return sql<Totals[]>`
    with e as (
      select project_id, visitor_id, type,
             case when ts - lag(ts) over (partition by project_id, visitor_id order by ts)
                       <= ${`${SESSION_GAP_MINUTES} minutes`}::interval
                  then 0 else 1 end as new_session
      from events
      where ts >= ${from} and ts < ${now}
    ),
    per_project as (
      select project_id,
             count(distinct visitor_id) as visitors,
             count(*) filter (where type = 'pageview') as pageviews,
             sum(new_session) as sessions
      from e group by 1
    )
    select p.owner_id as "userId",
           sum(pp.pageviews)::int as pageviews,
           sum(pp.visitors)::int as visitors,
           sum(pp.sessions)::int as sessions
    from per_project pp join projects p on p.id = pp.project_id
    group by 1`;
}

/**
 * The totals query reads every recent event, so its result is kept for a few
 * minutes. A stale result is served while one refresh runs in the background.
 */
export class LeaderboardCache {
  private value: Totals[] | null = null;
  private at = 0;
  private pending: Promise<Totals[]> | null = null;

  constructor(
    private sql: Sql,
    private ttlMs = 5 * 60_000,
  ) {}

  private refresh(): Promise<Totals[]> {
    this.pending ??= computeTotals(this.sql)
      .then((value) => {
        this.value = value;
        this.at = Date.now();
        return value;
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  async get(): Promise<Totals[]> {
    if (this.value && Date.now() - this.at < this.ttlMs) return this.value;
    const fresh = this.refresh();
    if (this.value && this.ttlMs > 0) {
      fresh.catch((err) => console.error("leaderboard refresh failed", err));
      return this.value;
    }
    return fresh;
  }
}

export type BoardKey = "pageviews" | "visitors" | "engagement";

export type BoardRow = {
  rank: number;
  value: number;
  /** Null when the account is in anonymous mode. */
  name: string | null;
  /** True only on the signed-in viewer's own row. */
  isYou: boolean;
};

export type Board = {
  key: BoardKey;
  rows: BoardRow[];
  /** The viewer's own row when it is not among `rows`. */
  you: BoardRow | null;
};

const METRICS: Record<BoardKey, (t: Totals) => number | null> = {
  pageviews: (t) => (t.pageviews > 0 ? t.pageviews : null),
  visitors: (t) => (t.visitors > 0 ? t.visitors : null),
  engagement: (t) =>
    t.sessions >= MIN_SESSIONS_FOR_ENGAGEMENT
      ? Math.round((t.pageviews / t.sessions) * 10) / 10
      : null,
};

/** Only a first name is ever published: the account name is a person's full name. */
export function publicName(name: string): string {
  return name.trim().split(/\s+/)[0] || "Hack Clubber";
}

/**
 * Turns totals into what may be published: a rank, a number, and a first name
 * unless the account is anonymous. No account ID, email, project or site is included.
 */
export async function buildBoards(
  sql: Sql,
  totals: Totals[],
  viewerId: string | null,
  limit = 10,
): Promise<Board[]> {
  const ranked = (Object.keys(METRICS) as BoardKey[]).map((key) => {
    const entries = totals
      .map((t) => ({ userId: t.userId, value: METRICS[key](t) }))
      .filter((e): e is { userId: string; value: number } => e.value !== null)
      .sort((a, b) => b.value - a.value || a.userId.localeCompare(b.userId));
    // Equal values share a rank.
    const withRank = entries.map((e, i) => ({
      ...e,
      rank: entries.findIndex((o) => o.value === e.value) + 1 || i + 1,
    }));
    const top = withRank.slice(0, limit);
    const mine = viewerId ? withRank.find((e) => e.userId === viewerId) : undefined;
    return { key, top, mine: mine && !top.includes(mine) ? mine : undefined };
  });

  const ids = [
    ...new Set(ranked.flatMap((b) => [...b.top, ...(b.mine ? [b.mine] : [])].map((e) => e.userId))),
  ];
  const users = ids.length
    ? await sql<{ id: string; name: string; anonymous: boolean }[]>`
        select id, name, leaderboard_anonymous as anonymous from users where id in ${sql(ids)}`
    : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  const row = (e: { userId: string; value: number; rank: number }): BoardRow => {
    const user = byId.get(e.userId);
    return {
      rank: e.rank,
      value: e.value,
      name: !user || user.anonymous ? null : publicName(user.name),
      isYou: e.userId === viewerId,
    };
  };
  return ranked.map((b) => ({
    key: b.key,
    // An account deleted since the totals were computed is dropped.
    rows: b.top.filter((e) => byId.has(e.userId)).map(row),
    you: b.mine ? row(b.mine) : null,
  }));
}

export async function isAnonymous(sql: Sql, userId: string): Promise<boolean> {
  const [row] = await sql<{ anonymous: boolean }[]>`
    select leaderboard_anonymous as anonymous from users where id = ${userId}`;
  return row?.anonymous ?? false;
}

export async function setAnonymous(sql: Sql, userId: string, anonymous: boolean): Promise<void> {
  await sql`update users set leaderboard_anonymous = ${anonymous} where id = ${userId}`;
}
