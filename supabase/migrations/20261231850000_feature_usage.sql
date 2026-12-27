-- Family School Management usage analytics (utils/featureUsage.js). A
-- real request: "Show tracking ... how many people are using the
-- different features ... Simply tracking usage." One row per account,
-- feature and day with a visit count - no page content, nothing a member
-- typed.
create table if not exists feature_usage_daily (
  feature text not null,
  account_id integer not null references member_accounts(id) on delete cascade,
  usage_date text not null,
  visits integer not null default 1,
  primary key (feature, account_id, usage_date)
);
create index if not exists idx_feature_usage_daily_date on feature_usage_daily(usage_date);
alter table feature_usage_daily enable row level security;
