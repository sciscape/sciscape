-- Start with recent admissions and propagate each distinct paper up the campaign graph.
create function sciscape_worker_v1.campaign_directory_page(
  p_as_of timestamptz,
  p_limit integer,
  p_field text default null,
  p_before_count bigint default null,
  p_before_at timestamptz default null,
  p_before_id text default null
)
returns setof jsonb
language sql stable security definer set search_path = ''
as $$
  with recursive scope as materialized (
    select p_as_of as as_of
    where p_as_of between now() - interval '1 hour' and now() + interval '5 seconds'
  ), recent_sources as materialized (
    select p.id
      from scope s
      join sciscape_private.publications p on p.accepted_at > s.as_of - interval '24 hours'
                                           and p.accepted_at <= s.as_of
  ), canonical as materialized (
    select id, canonical_id, is_canonical, accepted_at
      from sciscape_private.campaign_canonical
  ), parents as materialized (
    select child_id, parent_id from sciscape_private.effective_campaign_parents
  ), citing(campaign_id, paper_id) as (
    select cc.canonical_id, e.source_id
      from recent_sources r
      join sciscape_private.citation_edges e on e.source_id = r.id and e.source_is_paper
      join canonical cc on cc.id = e.target_id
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
      from scope s
      join canonical cc on cc.is_canonical and cc.accepted_at <= s.as_of
      left join counts c on c.campaign_id = cc.id
     where (p_field is null or exists (select 1 from field_members f where f.campaign_id = cc.id))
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
  select to_jsonb(p) || jsonb_build_object('papers_24h', r.papers_24h)
    from page r
    cross join lateral (
      select id, accepted_at, title, abstract, public_key, admission_accounts, current_accounts, publisher_names, proven_at
        from sciscape_catalog_v1.publications where id = r.id limit 1
    ) p
   order by r.papers_24h desc, r.accepted_at desc, r.id desc
$$;

revoke all on function sciscape_worker_v1.campaign_directory_page(timestamptz, integer, text, bigint, timestamptz, text) from public;
grant execute on function sciscape_worker_v1.campaign_directory_page(timestamptz, integer, text, bigint, timestamptz, text) to anon, authenticated, service_role;
