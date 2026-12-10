-- Keep the expensive rolling campaign aggregation off the homepage read path.
set local lock_timeout = '3s';

-- Homepage activity has a rolling window. Keep its newest result available
-- through ordinary admissions but withdraw it when visibility can narrow.
create table sciscape_private.campaign_field_activity_cache (
  singleton boolean primary key default true check (singleton),
  fields jsonb not null default '[]'::jsonb,
  updated_at timestamptz
);
comment on table sciscape_private.campaign_field_activity_cache is
  'Derived leaders and counts for the homepage campaign sidebar. Rebuilt after restore.';
insert into sciscape_private.campaign_field_activity_cache (singleton) values (true);

create view sciscape_private.visible_campaign_field_activity_snapshot as
select c.fields, c.updated_at
  from sciscape_private.campaign_field_activity_cache c
 where c.singleton and c.updated_at > now() - interval '10 minutes'
   and not exists (
     select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'campaign_activity_visibility'
   );

create function sciscape_private.invalidate_campaign_field_activity()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_argv[0] = 'admitted_campaign' then
    -- Revocations remove charters from the campaign graph. The signing-key
    -- index bounds the lookup to this author's publications.
    if not exists (
      select 1 from sciscape_private.publications p
       where p.key_x = new.key_x and p.accepted_at is not null
         and sciscape_private.is_campaign_categories(p.metadata -> 'categories')
    ) then
      return null;
    end if;
  end if;

  insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
  values ('campaign_activity_visibility', pg_current_xact_id()) on conflict do nothing;
  return null;
end
$$;

create trigger campaign_activity_blocked
  after insert on sciscape_private.block_events
  for each row when (new.action = 'block' and new.target_type in ('publication', 'key', 'account', 'domain_pattern'))
  execute function sciscape_private.invalidate_campaign_field_activity();
-- A retained association with an already-blocked account can hide a key
-- without creating another block event.
create trigger campaign_activity_blocked_claim
  after insert or update of key_x, account_type, account_id on sciscape_private.account_claims
  for each row when (sciscape_private.account_blocked(new.account_type, new.account_id))
  execute function sciscape_private.invalidate_campaign_field_activity();
create trigger campaign_activity_revoked
  after insert on sciscape_private.revocations
  for each row execute function sciscape_private.invalidate_campaign_field_activity('admitted_campaign');
create trigger campaign_activity_revocation_key_changed
  after update of key_x on sciscape_private.revocations
  for each row when (old.key_x is distinct from new.key_x)
  execute function sciscape_private.invalidate_campaign_field_activity();
create trigger campaign_activity_publication_changed
  after update of id, accepted_at, key_x, metadata on sciscape_private.publications
  for each row when (old.accepted_at is not null and
    (new.id is distinct from old.id or new.accepted_at is distinct from old.accepted_at or
     new.key_x is distinct from old.key_x or new.metadata is distinct from old.metadata))
  execute function sciscape_private.invalidate_campaign_field_activity();
create trigger campaign_activity_removed
  after delete or truncate on sciscape_private.publications
  for each statement execute function sciscape_private.invalidate_campaign_field_activity();
create trigger campaign_activity_edited
  after insert or truncate on sciscape_private.campaign_editorial_events
  for each statement execute function sciscape_private.invalidate_campaign_field_activity();
create trigger campaign_activity_edited
  after insert or update or delete or truncate on sciscape_private.campaign_fields
  for each statement execute function sciscape_private.invalidate_campaign_field_activity();
create trigger campaign_activity_edited
  after insert or update or delete or truncate on sciscape_private.campaign_field_subjects
  for each statement execute function sciscape_private.invalidate_campaign_field_activity();

-- Cache validation: change markers the Worker compares before serving cached
-- pages, sitemaps, or citation previews.
create or replace function sciscape_private.cache_versions()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'moderation_event_id', coalesce((select max(b.id) from sciscape_private.block_events b), 0),
    'latest_admission_at', (select max(p.accepted_at) from sciscape_private.publications p),
    'latest_revocation_at', (select max(r.verified_at) from sciscape_private.revocations r),
    'latest_claim_check_at', (select max(c.checked_at) from sciscape_private.account_claims c),
    'vote_event_count', (select count(*) from sciscape_private.vote_events),
    'vote_claim_count', (select count(*) from sciscape_private.vote_claims),
    'latest_claim_invalidation_at', (select max(c.invalidated_at) from sciscape_private.account_claims c),
    'latest_timestamp_proof_id', coalesce((select max(t.id) from sciscape_private.timestamp_proofs t), 0),
    'latest_campaign_event_id', coalesce((select max(e.id) from sciscape_private.campaign_editorial_events e), 0),
    'latest_campaign_field_at', (select max(f.updated_at) from sciscape_private.campaign_fields f),
    -- Keep the generation in the cache key even while its list is unavailable.
    'contributors_snapshot_at', (select c.updated_at from sciscape_private.catalog_contributors_cache c where c.singleton),
    'contributors_snapshot_available', exists (select 1 from sciscape_private.visible_contributors_snapshot),
    'campaign_activity_snapshot_at', (select c.updated_at from sciscape_private.campaign_field_activity_cache c where c.singleton),
    'campaign_activity_snapshot_available', exists (select 1 from sciscape_private.visible_campaign_field_activity_snapshot))
$$;

-- Count all recent field papers and choose leaders by activity in each campaign branch.
create function sciscape_private.compute_campaign_field_activity(p_as_of timestamptz)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with recursive recent_papers as materialized (
    select p.id, p.metadata -> 'categories' as categories
    from sciscape_private.publications p
    join sciscape_private.visible_catalog v on v.id = p.id
    where p.accepted_at between p_as_of - interval '24 hours' and p_as_of
      and not sciscape_private.is_campaign_categories(p.metadata -> 'categories')
      and not sciscape_private.is_workflow_categories(p.metadata -> 'categories')
      and not coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
  ),
  placements as materialized (
    select campaign_id, field_slug from sciscape_private.effective_campaign_fields
  ),
  parents as materialized (
    select child_id, parent_id from sciscape_private.effective_campaign_parents
  ),
  equivalents as materialized (
    select alias_id, canonical_id from sciscape_private.campaign_equivalents
  ),
  placed_campaigns as (
    select distinct campaign_id from placements
  ),
  cited_targets as materialized (
    select p.campaign_id as id, p.campaign_id from placed_campaigns p
     where not exists (select 1 from equivalents e where e.alias_id = p.campaign_id)
    union all
    select e.alias_id, p.campaign_id from placed_campaigns p
     join equivalents e on e.canonical_id = p.campaign_id
  ),
  cited_campaigns as (
    select e.source_id as paper_id, e.source_accepted_at as accepted_at, c.campaign_id
    from cited_targets c
    cross join lateral (
      select e.source_id, e.source_accepted_at from sciscape_private.citation_edges e
       where e.target_id = c.id and e.source_is_paper
         and e.source_accepted_at between p_as_of - interval '24 hours' and p_as_of
      offset 0
    ) e
    join recent_papers p on p.id = e.source_id
  ),
  ancestors(field_slug, campaign_id, paper_id, accepted_at) as (
    select f.field_slug, f.campaign_id, c.paper_id, c.accepted_at
    from cited_campaigns c join placements f on f.campaign_id = c.campaign_id
    union
    select a.field_slug, e.parent_id, a.paper_id, a.accepted_at
    from ancestors a
    join parents e on e.child_id = a.campaign_id
    join placements f on f.campaign_id = e.parent_id and f.field_slug = a.field_slug
  ),
  root_papers as materialized (
    select a.* from ancestors a
    where not exists (
      select 1 from parents e
      join placements f on f.campaign_id = e.parent_id and f.field_slug = a.field_slug
      where e.child_id = a.campaign_id
    )
  ),
  subject_categories as materialized (
    select distinct categories from recent_papers
  ),
  matched_categories as materialized (
    select distinct c.categories, m.field_slug
    from subject_categories c
    cross join lateral sciscape_private.campaign_subject_matches(c.categories) m
  ),
  field_papers as (
    select f.field_slug, c.paper_id
    from cited_campaigns c join placements f on f.campaign_id = c.campaign_id
    union
    select m.field_slug, p.id
    from matched_categories m join recent_papers p using (categories)
  ),
  field_totals as (
    select field_slug, count(*) as papers
    from field_papers group by field_slug
  ),
  campaign_totals as (
    select field_slug, campaign_id, count(*) as papers, max(accepted_at) as latest_paper
    from root_papers group by field_slug, campaign_id
  ),
  leaders as (
    select distinct on (field_slug) field_slug, campaign_id
    from campaign_totals order by field_slug, papers desc, latest_paper desc, campaign_id
  ),
  distinct_leaders as (
    -- Give a campaign that leads several fields one slot in the sidebar.
    select distinct on (l.campaign_id)
      f.slug, f.name, f.display_order, t.papers, l.campaign_id, p.metadata ->> 'title' as campaign_title
    from field_totals t
    join sciscape_private.campaign_fields f on f.slug = t.field_slug
    join leaders l on l.field_slug = f.slug
    join sciscape_private.publications p on p.id = l.campaign_id
    order by l.campaign_id, t.papers desc, f.display_order, f.slug
  ),
  top_fields as (
    select * from distinct_leaders
    order by papers desc, display_order, slug
    limit 5
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'slug', slug, 'name', name, 'papers', papers,
      'campaign_id', campaign_id, 'campaign_title', campaign_title
    ) order by papers desc, display_order, slug), '[]'::jsonb)
  from top_fields
$$;

create function sciscape_private.refresh_campaign_field_activity()
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_started timestamptz;
  v_fields jsonb;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('sciscape:campaign_field_activity', 0)) then
    return false;
  end if;

  v_started := clock_timestamp();
  if exists (select 1 from sciscape_private.visible_campaign_field_activity_snapshot
             where updated_at > v_started - interval '5 minutes') then
    return false;
  end if;

  -- Consume only the markers visible to the aggregation. A block committed
  -- while this statement runs still withdraws its result until the next tick.
  with consumed as (
    delete from sciscape_private.catalog_snapshot_dirty where snapshot = 'campaign_activity_visibility'
  )
  select sciscape_private.compute_campaign_field_activity(v_started) into v_fields;

  update sciscape_private.campaign_field_activity_cache
     set fields = v_fields, updated_at = v_started
   where singleton;
  return true;
end
$$;

create or replace function sciscape_worker_v1.campaign_field_activity(p_limit integer)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('hours', 24, 'fields', coalesce((
    select jsonb_agg(field order by position)
      from jsonb_array_elements(c.fields) with ordinality as f(field, position)
     where position <= least(5, greatest(p_limit, 0))
  ), '[]'::jsonb))
    from sciscape_private.visible_campaign_field_activity_snapshot c
$$;

comment on function sciscape_worker_v1.campaign_field_activity(integer) is
  'Reads the rolling 24-hour homepage campaign activity snapshot; null while stale or withdrawn.';

alter table sciscape_private.campaign_field_activity_cache enable row level security;
create policy operator_read on sciscape_private.campaign_field_activity_cache for select to sciscape_operator using (true);
revoke all on sciscape_private.campaign_field_activity_cache, sciscape_private.visible_campaign_field_activity_snapshot
  from public, anon, authenticated, service_role;
grant select on sciscape_private.campaign_field_activity_cache, sciscape_private.visible_campaign_field_activity_snapshot
  to sciscape_operator;

revoke all on function sciscape_private.invalidate_campaign_field_activity(),
  sciscape_private.compute_campaign_field_activity(timestamptz), sciscape_private.refresh_campaign_field_activity()
  from public, anon, authenticated, service_role;

-- Take the exclusive marker-table lock after installing triggers on its writers.
alter table sciscape_private.catalog_snapshot_dirty
  drop constraint catalog_snapshot_dirty_snapshot_check,
  add constraint catalog_snapshot_dirty_snapshot_check
    check (snapshot in ('catalog', 'campaign_fields', 'contributors', 'contributors_visibility', 'campaign_activity_visibility'));
