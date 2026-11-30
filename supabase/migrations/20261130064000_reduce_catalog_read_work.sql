-- Bound catalog reads without changing results or public cursors.
set local lock_timeout = '5s';

create or replace function sciscape_worker_v1.campaign_directory_page(
  p_limit integer,
  p_as_of timestamptz default null,
  p_field text default null,
  p_before_count bigint default null,
  p_before_at timestamptz default null,
  p_before_id text default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_as_of timestamptz := coalesce(p_as_of, now());
  v_rows jsonb;
begin
  if v_as_of < now() - interval '1 hour' or v_as_of > now() + interval '1 minute' then
    raise exception using errcode = '22023', message = 'campaign activity cutoff out of range';
  end if;

  with recursive canonical as materialized (
    select id, canonical_id, is_canonical, accepted_at
      from sciscape_private.campaign_canonical
  ), parents as materialized (
    select child_id, parent_id from sciscape_private.effective_campaign_parents
  ), citing(campaign_id, paper_id) as (
    -- The partial target/time index skips citations to unrelated papers.
    select cc.canonical_id, e.source_id
      from canonical cc
      cross join lateral (
        select e.source_id from sciscape_private.citation_edges e
         where e.target_id = cc.id and e.source_is_paper
           and e.source_accepted_at > v_as_of - interval '24 hours' and e.source_accepted_at <= v_as_of
        offset 0
      ) e
    union
    select p.parent_id, c.paper_id
      from citing c join parents p on p.child_id = c.campaign_id
  ), counts as (
    select campaign_id, count(*) as papers_24h from citing group by campaign_id
  ), field_members as materialized (
    select campaign_id from sciscape_private.effective_campaign_fields
     where p_field is not null and field_slug = p_field
  ), roots as (
    select cc.id, cc.accepted_at, coalesce(c.papers_24h, 0) as papers_24h
      from canonical cc
      left join counts c on c.campaign_id = cc.id
     where cc.is_canonical and cc.accepted_at <= v_as_of
       and (p_field is null or exists (select 1 from field_members f where f.campaign_id = cc.id))
       and not exists (
         select 1 from parents p where p.child_id = cc.id
           and (p_field is null or exists (select 1 from field_members f where f.campaign_id = p.parent_id))
       )
  ), page as materialized (
    select * from roots r
     where p_before_at is null or (r.papers_24h, r.accepted_at, r.id) < (p_before_count, p_before_at, p_before_id)
     order by r.papers_24h desc, r.accepted_at desc, r.id desc
     limit greatest(0, least(p_limit, 51))
  )
  select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('papers_24h', r.papers_24h)
                            order by r.papers_24h desc, r.accepted_at desc, r.id desc), '[]'::jsonb)
    into v_rows
    from page r
    cross join lateral (
      select id, accepted_at, title, abstract, public_key, admission_accounts, current_accounts, publisher_names, proven_at
        from sciscape_catalog_v1.publications where id = r.id limit 1
    ) p;

  return jsonb_build_object('as_of', v_as_of, 'rows', v_rows);
end
$$;

create function sciscape_worker_v1.campaign_tree(p_roots text[], p_levels integer default 4)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with recursive parents as materialized (
    select child_id, parent_id from sciscape_private.effective_campaign_parents
  ), seed as (
    select array(select id from unnest(p_roots) id where id is not null limit 24) collate "C" as roots
  ), walk(depth, frontier, seen, links, partial) as (
    select 0, roots, roots, '[]'::jsonb, coalesce(cardinality(p_roots), 0) > 24
    from seed
    union all
    select w.depth + 1, next.frontier, w.seen || next.frontier, next.links,
           w.partial or cardinality(w.frontier) > 24 or next.trimmed
    from walk w
    cross join lateral (
      with matches as materialized (
        select child_id, parent_id from parents where parent_id = any(w.frontier[1:24])
      ), children as materialized (
        select p.id, p.campaign_activity_at as activity_at
        from (select distinct child_id from matches) c
        cross join lateral (
          select id, campaign_activity_at from sciscape_catalog_v1.publications
           where id = c.child_id and not revoked limit 1
        ) p
      ), ranked as (
        select c.id, c.activity_at, m.parent_id,
               row_number() over (partition by m.parent_id order by c.activity_at desc, c.id desc) as position,
               case when cardinality(w.frontier) = 1 then 48 else 12 end as cap
        from matches m join children c on c.id = m.child_id
      ), grouped as (
        select id, activity_at,
               array_agg('sci:sha256:' || parent_id order by parent_id) filter (where position <= cap) as targets,
               bool_or(position > cap) as trimmed
        from ranked group by id, activity_at
      )
      select coalesce(array_agg(id order by activity_at desc, id desc)
               filter (where targets is not null and id <> all(w.seen)), '{}') as frontier,
             coalesce(jsonb_agg(jsonb_build_object('id', id, 'targets', targets) order by activity_at desc, id desc)
               filter (where targets is not null), '[]'::jsonb) as links,
             coalesce(bool_or(trimmed), false) as trimmed
      from grouped
    ) next
    where w.depth < greatest(0, least(p_levels, 4)) and cardinality(w.frontier) > 0
  ), links as materialized (
    select w.depth, n.ordinality, n.link
    from walk w cross join lateral jsonb_array_elements(w.links) with ordinality n(link, ordinality)
  ), display as materialized (
    select p.* from (select distinct link ->> 'id' as id from links) c
    cross join lateral (
      select id, title, abstract, public_key, admission_accounts, current_accounts, publisher_names, proven_at
      from sciscape_catalog_v1.publications where id = c.id limit 1
    ) p
  )
  select jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(to_jsonb(d) || jsonb_build_object('targets', l.link -> 'targets')
                 order by l.depth, l.ordinality), '[]'::jsonb)
               from links l join display d on d.id = l.link ->> 'id'),
    'partial', (select partial or cardinality(frontier) > 0 from walk order by depth desc limit 1)
  )
$$;

create or replace function sciscape_worker_v1.campaign_field_activity(p_limit integer)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with recursive placements as materialized (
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

revoke all on function sciscape_worker_v1.campaign_tree(text[], integer) from public, anon, authenticated, service_role;
grant execute on function sciscape_worker_v1.campaign_tree(text[], integer) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
