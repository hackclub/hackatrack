create table users (
  id          bigint generated always as identity primary key,
  oauth_sub   text not null unique,
  email       text not null,
  name        text not null default '',
  slack_id    text,
  created_at  timestamptz not null default now()
);
create index users_slack_id_idx on users (slack_id);

-- id is the SHA-256 of the cookie value, so a database leak does not yield usable sessions.
create table sessions (
  id          text primary key,
  user_id     bigint not null references users (id) on delete cascade,
  expires_at  timestamptz not null
);

create table access_tokens (
  id            bigint generated always as identity primary key,
  user_id       bigint not null references users (id) on delete cascade,
  name          text not null,
  token_hash    text not null unique,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);
create index access_tokens_user_idx on access_tokens (user_id);

create table admins (
  slack_id          text primary key,
  added_by_user_id  bigint not null references users (id),
  added_at          timestamptz not null default now()
);

create table admin_changes (
  id             bigint generated always as identity primary key,
  action         text not null check (action in ('add', 'remove')),
  slack_id       text not null,
  actor_user_id  bigint not null references users (id),
  at             timestamptz not null default now()
);

create table projects (
  id               uuid primary key default gen_random_uuid(),
  owner_id         bigint not null references users (id) on delete cascade,
  name             text not null,
  shared           boolean not null default true,
  write_key        text not null unique,
  allowed_origins  text[] not null default '{}',
  created_at       timestamptz not null default now(),
  unique (owner_id, name)
);

-- Raw events. No foreign key to projects: inserts are the hot path, and project
-- deletion removes its events explicitly in the same transaction.
create table events (
  project_id     uuid not null,
  ts             timestamptz not null default now(),
  type           text not null check (type in ('pageview', 'custom')),
  name           text,
  path           text,
  referrer_host  text,
  utm_source     text,
  utm_medium     text,
  utm_campaign   text,
  country        text,
  timezone       text,
  device         text,
  browser        text,
  os             text,
  visitor_id     text not null,
  props          jsonb
) partition by range (ts);

create index events_project_ts_idx on events (project_id, ts);
-- Covers session and retention queries: read in visitor and time order without touching the table.
create index events_project_visitor_ts_idx on events (project_id, visitor_id, ts) include (type);
