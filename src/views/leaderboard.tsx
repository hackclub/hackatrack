import type { FC } from "hono/jsx";
import {
  type Board,
  type BoardKey,
  type BoardRow,
  LEADERBOARD_DAYS,
  MIN_SESSIONS_FOR_ENGAGEMENT,
  REVENUE_FRESH_HOURS,
} from "../leaderboard.ts";
import { Icon, type IconName } from "./layout.tsx";

const BOARDS: Record<BoardKey, { title: string; unit: string; icon: IconName; color: string }> = {
  pageviews: { title: "Most page visits", unit: "page visits", icon: "eye", color: "orange" },
  visitors: { title: "Most visitors", unit: "visitors", icon: "person", color: "blue" },
  engagement: {
    title: "Best engagement",
    unit: "page visits per session",
    icon: "repeat",
    color: "green",
  },
  revenue: {
    title: "Most revenue",
    unit: "net revenue verified by Stripe, in US dollars",
    icon: "chart",
    color: "yellow",
  },
};

const format = (key: BoardKey, value: number) =>
  key === "engagement"
    ? value.toFixed(1)
    : `${key === "revenue" ? "$" : ""}${value.toLocaleString("en-US")}`;

const Row: FC<{ board: BoardKey; row: BoardRow }> = ({ board, row }) => (
  <li class={row.isYou ? "you" : undefined}>
    <span class={row.rank <= 3 ? `rank r${row.rank}` : "rank"}>{row.rank}</span>
    <span class={row.name === null ? "who anon" : "who"}>
      {row.name ?? "Anonymous"}
      {row.isYou && " (you)"}
    </span>
    <b>{format(board, row.value)}</b>
  </li>
);

export const BoardPanel: FC<{ board: Board }> = ({ board }) => {
  const meta = BOARDS[board.key];
  return (
    <div class="panel">
      <div class="head">
        <h2>{meta.title}</h2>
        <span class={`disc c-${meta.color}`}>
          <Icon name={meta.icon} />
        </span>
      </div>
      {board.rows.length === 0 ? (
        <p class="muted">No one is on this board yet.</p>
      ) : (
        <ol class="board">
          {board.rows.map((row) => (
            <Row board={board.key} row={row} />
          ))}
          {board.you && <Row board={board.key} row={board.you} />}
        </ol>
      )}
      <p class="muted small">
        {meta.unit[0]!.toUpperCase() + meta.unit.slice(1)}, last {LEADERBOARD_DAYS} days.
        {board.key === "engagement" &&
          ` At least ${MIN_SESSIONS_FOR_ENGAGEMENT} sessions to qualify.`}
        {board.key === "revenue" &&
          ` Members choose to appear here. Sales a project reports itself do not count, and neither does a project Stripe has not been read for in ${REVENUE_FRESH_HOURS} hours.`}
      </p>
    </div>
  );
};
