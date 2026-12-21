-- Sales a project reports about itself through /ingest. They are kept apart from
-- events, so no report has to learn to skip them, and apart from anything verified:
-- the write key that sends them is public, so they are only as trustworthy as a page visit.
create table reported_sales (
  id          bigint generated always as identity primary key,
  project_id  uuid not null references projects (id) on delete cascade,
  ts          timestamptz not null default now(),
  -- In the currency's smallest unit: cents for USD, whole yen for JPY.
  amount      bigint not null check (amount > 0),
  currency    text not null check (currency ~ '^[A-Z]{3}$'),
  -- The sender's own ID for the sale. Sending it again changes nothing.
  sale_id     text,
  visitor_id  text,
  unique (project_id, sale_id)
);

create index reported_sales_project_ts_idx on reported_sales (project_id, ts);
