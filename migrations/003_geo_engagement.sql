-- Region and city for each event, and visible time reported by the snippet.
-- All three columns are nullable with no default, so existing rows are not rewritten.
alter table events
  add column region           text,     -- ISO 3166-2 code such as 'US-CA'
  add column city_id          integer,  -- GeoNames ID; the name lives in cities
  add column engaged_seconds  integer;  -- set only on engagement events

-- An engagement event carries how long a page was visible. It is not a page
-- visit or a custom event, and reports must not count it as either.
alter table events drop constraint events_type_check;
alter table events add constraint events_type_check
  check (type in ('pageview', 'custom', 'engagement'));

-- Names are stored once per place instead of on every event.
create table regions (
  code  text primary key,
  name  text not null
);

-- Coordinates are the city's, rounded to two decimal places. No event has its own.
create table cities (
  id       integer primary key,
  name     text not null,
  country  text not null,
  region   text,
  lat      real,
  lon      real
);
