insert into sciscape_private.campaign_fields (slug, name, description, display_order)
values ('linguistics', 'Linguistics', 'Language structure, variation, change, and use.', 120)
on conflict (slug) do nothing;

-- Include the standard ANZSRC group and the spellings already in the catalog.
insert into sciscape_private.campaign_field_subjects (field_slug, scheme, code_pattern) values
  ('linguistics', 'anzsrc-for-2020', '4704*'),
  ('linguistics', 'anzsrc-for', '4704'),
  ('linguistics', 'anzsrc', '470409')
on conflict do nothing;

-- The existing root charter predates subject tagging. Its descendants inherit
-- this placement. Fresh databases and test catalogs may have no copy of it.
select sciscape_private.set_campaign_decision(
  'field_placement', 'approve', c.id, 'linguistics',
  'Place the existing charter on grammatical roles in the Linguistics field.', 'catalog migration')
from sciscape_private.visible_campaigns c
where c.id = '014bbd256f10413ed579d638e4ae7221282687577f733bed757d91d561ae2f52'
  and not exists (
    select 1 from sciscape_private.active_campaign_decisions d
    where d.decision_type = 'field_placement' and d.subject_id = c.id and d.target_id = 'linguistics'
  );

-- Seed the new field's directory total without waiting for the next refresh.
update sciscape_private.campaign_field_totals_cache set updated_at = null;
select sciscape_private.refresh_campaign_field_totals();

-- Count all recent field papers and choose leaders by activity in each campaign branch.
create or replace function sciscape_worker_v1.campaign_field_activity(p_limit integer)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with recursive recent_papers as materialized (
    select p.id, p.metadata -> 'categories' as categories
    from sciscape_private.publications p
    join sciscape_private.visible_catalog v on v.id = p.id
    where p.accepted_at between now() - interval '24 hours' and now()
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
         and e.source_accepted_at between now() - interval '24 hours' and now()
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
    limit least(5, greatest(p_limit, 0))
  )
  select jsonb_build_object(
    'hours', 24,
    'fields', coalesce((select jsonb_agg(jsonb_build_object(
      'slug', slug, 'name', name, 'papers', papers,
      'campaign_id', campaign_id, 'campaign_title', campaign_title
    ) order by papers desc, display_order, slug) from top_fields), '[]'::jsonb)
  )
$$;

notify pgrst, 'reload schema';
