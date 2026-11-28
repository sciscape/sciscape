create table sciscape_private.campaign_curation (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('field', 'parent', 'same')),
  campaign_id text collate "C" not null check (campaign_id ~ '^[0-9a-f]{64}$'),
  target text collate "C" not null check (
    (kind = 'field' and target ~ '^[a-z][a-z0-9-]{0,39}$')
    or (kind <> 'field' and target ~ '^[0-9a-f]{64}$' and target <> campaign_id)
  ),
  decision text not null check (decision in ('add', 'remove', 'default')),
  reason text not null check (length(btrim(reason)) between 1 and 2000),
  decided_by text not null default session_user,
  decided_at timestamptz not null default now()
);

create index campaign_curation_pair on sciscape_private.campaign_curation (kind, campaign_id, target, id desc);

create function sciscape_private.campaign_curation_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'campaign_curation is append-only' using errcode = '55000';
end
$$;

create trigger campaign_curation_append_only
  before update or delete on sciscape_private.campaign_curation
  for each row execute function sciscape_private.campaign_curation_append_only();
