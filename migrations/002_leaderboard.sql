-- Anonymous mode: the account keeps its place and numbers on the public
-- leaderboard, but its name is never shown.
alter table users add column leaderboard_anonymous boolean not null default false;
