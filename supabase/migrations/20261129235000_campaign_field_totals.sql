set local lock_timeout = '5s';

-- Count each paper once per field, even if both sources match it.
create function sciscape_private.campaign_field_paper_counts()
returns jsonb
language sql stable set search_path = ''
as $$
  with field_placements as materialized (
    select campaign_id, field_slug, search_approved
      from sciscape_private.effective_campaign_fields
  ),
  field_charters as (
    select field_slug, campaign_id as id from field_placements where search_approved
    union
    select p.field_slug, eq.alias_id
      from field_placements p
      join sciscape_private.campaign_equivalents eq on eq.canonical_id = p.campaign_id
     where p.search_approved
  ),
  field_campaign_papers as (
    select fc.field_slug, e.source_id as paper_id
      from field_charters fc
      join sciscape_private.citation_edges e on e.target_id = fc.id
     where not e.source_is_campaign
  ),
  field_subject_keys as (
    select s.field_slug, array_agg(distinct s.scheme || ':' || s.code_pattern) as keys
      from sciscape_private.campaign_field_subjects s
     group by s.field_slug
  ),
  field_subject_candidates as materialized (
    select fsk.field_slug, p.id as paper_id, p.metadata -> 'categories' as categories
      from field_subject_keys fsk
      join sciscape_private.publications p
        on sciscape_private.category_match_keys(p.metadata -> 'categories') && fsk.keys
      join sciscape_private.visible_catalog v on v.id = p.id
     where not sciscape_private.is_campaign_categories(p.metadata -> 'categories')
  ),
  subject_categories as materialized (
    select distinct categories from field_subject_candidates
  ),
  matched_categories as materialized (
    select c.categories, m.field_slug
      from subject_categories c
      cross join lateral (
        select distinct sm.field_slug
          from sciscape_private.campaign_subject_matches(c.categories) sm
      ) m
  ),
  field_subject_papers as (
    select c.field_slug, c.paper_id
      from field_subject_candidates c
      join matched_categories m using (categories, field_slug)
  ),
  field_papers as (
    select field_slug, count(*) as paper_count
      from (
        select field_slug, paper_id from field_campaign_papers
        union
        select field_slug, paper_id from field_subject_papers
      ) u
     group by field_slug

  )
  select coalesce(jsonb_object_agg(field_slug, paper_count), '{}'::jsonb) from field_papers
$$;

-- Keep field configuration and campaign placement live. Only the expensive
-- per-field paper totals come from the background snapshot.
create function sciscape_private.campaign_field_summary(p_paper_counts jsonb)
returns jsonb
language sql stable set search_path = ''
as $$
  with field_campaign_counts as (
    select field_slug, count(*) as campaign_count,
           count(*) filter (where search_approved) as approved_campaign_count
      from sciscape_private.effective_campaign_fields
     group by field_slug
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'slug', f.slug,
      'name', f.name,
      'description', f.description,
      'display_order', f.display_order,
      'subjects', coalesce((
        select jsonb_agg(jsonb_build_object('scheme', s.scheme, 'code_pattern', s.code_pattern)
                         order by s.scheme, s.code_pattern)
          from sciscape_private.campaign_field_subjects s
         where s.field_slug = f.slug
      ), '[]'::jsonb),
      'campaign_count', coalesce(fcc.campaign_count, 0),
      'approved_campaign_count', coalesce(fcc.approved_campaign_count, 0),
      'paper_count', coalesce((p_paper_counts ->> f.slug)::bigint, 0)
    ) order by f.display_order, f.slug
  ), '[]'::jsonb)
  from sciscape_private.campaign_fields f
  left join field_campaign_counts fcc on fcc.field_slug = f.slug
$$;

-- Use the catalog revision for admissions, citations and visibility changes.
-- The second revision covers events that only change field membership.
create table sciscape_private.campaign_field_totals_cache (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 1,
  refreshed_revision bigint not null default 0,
  refreshed_catalog_revision bigint not null default 0,
  paper_counts jsonb not null default '{}'::jsonb,
  updated_at timestamptz
);
comment on table sciscape_private.campaign_field_totals_cache is
  'Derived field totals, keyed by field slug. Rebuilt after restore.';
insert into sciscape_private.campaign_field_totals_cache (singleton) values (true);

create function sciscape_private.invalidate_campaign_field_totals()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update sciscape_private.campaign_field_totals_cache set revision = revision + 1 where singleton;
  return null;
end
$$;

create trigger campaign_field_totals_changed
  after insert or update or delete or truncate on sciscape_private.revocations
  for each statement execute function sciscape_private.invalidate_campaign_field_totals();
create trigger campaign_field_totals_changed
  after insert or update or delete or truncate on sciscape_private.campaign_fields
  for each statement execute function sciscape_private.invalidate_campaign_field_totals();
create trigger campaign_field_totals_changed
  after insert or update or delete or truncate on sciscape_private.campaign_field_subjects
  for each statement execute function sciscape_private.invalidate_campaign_field_totals();
create trigger campaign_field_totals_changed
  after insert or truncate on sciscape_private.campaign_editorial_events
  for each statement execute function sciscape_private.invalidate_campaign_field_totals();

create function sciscape_private.refresh_campaign_field_totals()
returns boolean
language plpgsql security definer set search_path = ''
set work_mem = '64MB'
as $$
declare
  v_cache sciscape_private.campaign_field_totals_cache%rowtype;
  v_revision bigint;
  v_catalog_revision bigint;
  v_paper_counts jsonb;
  v_started timestamptz;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('sciscape:campaign_field_totals', 0)) then
    return false;
  end if;

  select * into strict v_cache from sciscape_private.campaign_field_totals_cache where singleton;
  if v_cache.updated_at > clock_timestamp() - interval '5 minutes' then
    return false;
  end if;

  select revision into strict v_catalog_revision from sciscape_private.catalog_totals_cache where singleton;
  if v_cache.updated_at is not null and v_cache.revision = v_cache.refreshed_revision
     and v_catalog_revision = v_cache.refreshed_catalog_revision then
    return false;
  end if;

  v_started := clock_timestamp();
  -- Capture both revisions and the counts in one snapshot. A change during
  -- the refresh leaves the new snapshot dirty for the next run.
  select fields.revision, catalog.revision, sciscape_private.campaign_field_paper_counts()
    into strict v_revision, v_catalog_revision, v_paper_counts
    from sciscape_private.campaign_field_totals_cache fields
    cross join sciscape_private.catalog_totals_cache catalog
   where fields.singleton and catalog.singleton;

  update sciscape_private.campaign_field_totals_cache
     set paper_counts = v_paper_counts, updated_at = v_started,
         refreshed_revision = v_revision, refreshed_catalog_revision = v_catalog_revision
   where singleton;
  return true;
end
$$;

select sciscape_private.refresh_campaign_field_totals();

create or replace function sciscape_worker_v1.campaign_fields()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select sciscape_private.campaign_field_summary(c.paper_counts)
    from sciscape_private.campaign_field_totals_cache c
   where c.singleton
$$;

alter table sciscape_private.campaign_field_totals_cache enable row level security;
create policy operator_read on sciscape_private.campaign_field_totals_cache for select to sciscape_operator using (true);
revoke all on sciscape_private.campaign_field_totals_cache from public, anon, authenticated, service_role;
grant select on sciscape_private.campaign_field_totals_cache to sciscape_operator;
revoke all on function
  sciscape_private.campaign_field_paper_counts(),
  sciscape_private.campaign_field_summary(jsonb),
  sciscape_private.invalidate_campaign_field_totals(),
  sciscape_private.refresh_campaign_field_totals()
from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
