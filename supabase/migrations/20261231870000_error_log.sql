-- Security audit (error monitoring): on Netlify, errors only reached the
-- function log, which nobody watches. utils/logger.js now also saves each
-- one here so Main Admin -> Settings -> Error Log can show them, and an
-- admin gets at most one alert email an hour while errors are happening.
create table if not exists error_events (
  id serial primary key,
  created_at text not null default now_text(),
  context text not null default '',
  message text not null default '',
  detail text not null default ''
);
create index if not exists idx_error_events_created on error_events(created_at);
alter table error_events enable row level security;
