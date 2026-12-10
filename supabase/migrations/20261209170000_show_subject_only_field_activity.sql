-- Include fields with recent subject matches and keep the linked-only response for older Workers.
create or replace function sciscape_private.compute_campaign_field_activity(p_as_of timestamptz)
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
      and not sciscape_private.is_landscape_submission_categories(p.metadata -> 'categories')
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
    -- Link each campaign once, under its highest-ranked field.
    select distinct on (l.campaign_id) l.field_slug, l.campaign_id
    from leaders l
    join field_totals t on t.field_slug = l.field_slug
    join sciscape_private.campaign_fields f on f.slug = l.field_slug
    order by l.campaign_id, t.papers desc, f.display_order, f.slug
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'slug', f.slug, 'name', f.name, 'papers', t.papers,
      'campaign_id', l.campaign_id, 'campaign_title', p.metadata ->> 'title'
    ) order by t.papers desc, f.display_order, f.slug), '[]'::jsonb)
  from field_totals t
  join sciscape_private.campaign_fields f on f.slug = t.field_slug
  left join distinct_leaders l on l.field_slug = f.slug
  left join sciscape_private.publications p on p.id = l.campaign_id
$$;

create or replace function sciscape_worker_v1.campaign_field_activity(p_limit integer)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'hours', 24,
    -- Older Workers require a campaign link on every row, including in D1.
    'fields', coalesce((
      select jsonb_agg(field order by position) from (
        select field, position
          from jsonb_array_elements(c.fields) with ordinality as f(field, position)
         where field ->> 'campaign_id' is not null
         order by position limit least(5, greatest(p_limit, 0))
      ) as linked_fields
    ), '[]'::jsonb),
    'active_fields', coalesce((
      select jsonb_agg(field order by position)
        from jsonb_array_elements(c.fields) with ordinality as f(field, position)
       where position <= least(5, greatest(p_limit, 0))
    ), '[]'::jsonb)
  )
    from sciscape_private.visible_campaign_field_activity_snapshot c
$$;
