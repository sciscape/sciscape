-- Keep a narrow ordering index, including publications with no assessment.
-- Admission and rating triggers also rebuild it on restore, in either revision order.
create table sciscape_private.discovery_order (
  publication_id text collate "C" primary key references sciscape_private.publications(id) on delete cascade,
  accepted_at timestamptz not null,
  score integer not null default -1 check (score between -1 and 20),
  revision integer not null default 0
);
create index discovery_order_rank on sciscape_private.discovery_order(score desc, accepted_at desc, publication_id desc);
alter table sciscape_private.discovery_order enable row level security;
create policy operator_read on sciscape_private.discovery_order for select to sciscape_operator using (true);
revoke all on sciscape_private.discovery_order from public, anon, authenticated, service_role;
grant select on sciscape_private.discovery_order to sciscape_operator;

create function sciscape_private.discovery_total(a jsonb)
returns integer language sql immutable set search_path = '' as $$
  select (a #>> '{scores,consequence,score}')::integer
       + (a #>> '{scores,surprise,score}')::integer
       + (a #>> '{scores,leverage,score}')::integer
       + (a #>> '{scores,insight,score}')::integer
       + (a #>> '{scores,wow,score}')::integer
$$;

create function sciscape_private.discovery_enabled()
returns boolean language sql stable set search_path = '' as $$
  select not exists (select 1 from sciscape_private.revocations where key_x = 'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY')
     and not exists (select 1 from sciscape_private.blocked_signing_keys where key_x = 'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY')
$$;

create function sciscape_private.sync_discovery_order()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'rating_events' then
    insert into sciscape_private.discovery_order as d(publication_id, accepted_at, score, revision)
      select p.id, p.accepted_at, sciscape_private.discovery_total(new.assessment), new.revision
        from sciscape_private.publications p
       where p.id = new.publication_id and p.accepted_at is not null
      on conflict (publication_id) do update set score = excluded.score, revision = excluded.revision
       where d.revision < excluded.revision;
  elsif new.accepted_at is not null then
    insert into sciscape_private.discovery_order(publication_id, accepted_at)
      values (new.id, new.accepted_at)
      on conflict (publication_id) do update set accepted_at = excluded.accepted_at;
  end if;
  return null;
end
$$;
revoke all on function sciscape_private.discovery_total(jsonb), sciscape_private.discovery_enabled(),
  sciscape_private.sync_discovery_order() from public, anon, authenticated, service_role;
grant execute on function sciscape_private.discovery_enabled() to sciscape_operator;

create trigger discovery_order_admission after insert or update of accepted_at on sciscape_private.publications
  for each row execute function sciscape_private.sync_discovery_order();
create trigger discovery_order_rating after insert on sciscape_private.rating_events
  for each row when (new.rubric = 'discovery/0.1' and new.model = 'gpt-6.2-sol'
                     and new.key_x = 'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY')
  execute function sciscape_private.sync_discovery_order();
