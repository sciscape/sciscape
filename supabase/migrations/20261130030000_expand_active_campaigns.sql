-- Count distinct papers from the last 24 hours under each field root, including shared descendants.
create function sciscape_worker_v1.campaign_field_activity(p_limit integer)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with recursive recent_sources as materialized (
    select id
    from sciscape_private.publications
    where accepted_at between now() - interval '24 hours' and now()
  ),
  placements as materialized (
    select campaign_id, field_slug from sciscape_private.effective_campaign_fields
  ),
  parents as materialized (
    select child_id, parent_id from sciscape_private.effective_campaign_parents
  ),
  cited_campaigns as (
    select e.source_id as paper_id, e.source_accepted_at as accepted_at,
           coalesce(eq.canonical_id, e.target_id) as campaign_id
    from recent_sources r
    join sciscape_private.citation_edges e on e.source_id = r.id and e.source_is_paper
    left join sciscape_private.campaign_equivalents eq on eq.alias_id = e.target_id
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
  field_totals as (
    select field_slug, count(distinct paper_id) as papers
    from root_papers group by field_slug
  ),
  campaign_totals as (
    select field_slug, campaign_id, count(*) as papers, max(accepted_at) as latest_paper
    from root_papers group by field_slug, campaign_id
  ),
  leaders as (
    select distinct on (field_slug) field_slug, campaign_id
    from campaign_totals order by field_slug, papers desc, latest_paper desc, campaign_id
  ),
  top_fields as (
    select f.slug, f.name, f.display_order, t.papers, l.campaign_id, p.metadata ->> 'title' as campaign_title
    from field_totals t
    join sciscape_private.campaign_fields f on f.slug = t.field_slug
    join leaders l on l.field_slug = f.slug
    join sciscape_private.publications p on p.id = l.campaign_id
    order by t.papers desc, f.display_order, f.slug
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

-- Keep the three-entry response available for Workers deployed before p_limit.
create or replace function sciscape_worker_v1.campaign_field_activity()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select sciscape_worker_v1.campaign_field_activity(3)
$$;

revoke all on function sciscape_worker_v1.campaign_field_activity(integer) from public, anon, authenticated, service_role;
grant execute on function sciscape_worker_v1.campaign_field_activity(integer) to anon, authenticated, service_role;
