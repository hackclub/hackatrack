-- Verified revenue: a project's owner supplies a read-only restricted Stripe key,
-- and payments are read from Stripe with it on a schedule.

-- One row per connected project. The key is stored encrypted under a secret that is
-- not in the database (see src/stripe/crypto.ts).
create table stripe_connections (
  project_id         uuid primary key references projects (id) on delete cascade,
  key_ciphertext     text not null,
  -- Shown on the settings page so the owner can tell which key is stored.
  key_last4          text not null,
  -- Null when the key is not permitted to read its own account. Unique, so an
  -- account connects to one project only.
  stripe_account_id  text unique,
  connected_by       bigint references users (id) on delete set null,
  connected_at       timestamptz not null default now(),
  -- Null until the first import finishes.
  last_synced_at     timestamptz,
  -- Set when Stripe refuses the key. The connection is not read again until the
  -- owner supplies a working key.
  sync_error         text
);

-- One row per successful live payment, updated in place as it is refunded or disputed.
-- The primary key is across all projects: a payment never counts for two.
create table stripe_payments (
  charge_id        text primary key,
  project_id       uuid not null references stripe_connections (project_id) on delete cascade,
  created_at       timestamptz not null,
  currency         text not null check (currency ~ '^[A-Z]{3}$'),
  -- All three in the currency's smallest unit.
  amount           bigint not null check (amount >= 0),
  amount_refunded  bigint not null default 0 check (amount_refunded >= 0),
  amount_disputed  bigint not null default 0 check (amount_disputed >= 0),
  -- US dollars per one whole unit of the currency on the day of the payment.
  -- Null while no rate is known; such a payment is left out of dollar totals.
  usd_rate         double precision
);

create index stripe_payments_project_created_idx on stripe_payments (project_id, created_at);
create index stripe_payments_created_idx on stripe_payments (created_at);

create table fx_rates (
  day           date not null,
  currency      text not null,
  usd_per_unit  double precision not null check (usd_per_unit > 0),
  primary key (day, currency)
);

-- Showing revenue on the public leaderboard is opt-in.
alter table users add column leaderboard_revenue boolean not null default false;
