-- Take a bounded, ordered slice per charter. Each (target, source) pair is
-- unique, so a paper beyond that slice already has a full page ahead of it.
create or replace function sciscape_worker_v1.campaign_branch_papers(
  p_id text,
  p_limit integer,
  p_before_at timestamptz default null,
  p_before_id text default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_charters text[] := sciscape_private.campaign_branch_charters(p_id);
  v_limit integer := greatest(0, least(p_limit, 51));
begin
  if v_charters is null then
    return null;
  end if;

  return (
    with selected as materialized (
      select recent.id, max(recent.accepted_at) as accepted_at
        from unnest(v_charters) as charter(id)
        cross join lateral (
          select e.source_id as id, e.source_accepted_at as accepted_at
            from sciscape_private.citation_edges e
           where e.target_id = charter.id
             and e.source_is_paper
             and (p_before_at is null or (e.source_accepted_at, e.source_id) < (p_before_at, p_before_id))
           order by e.source_accepted_at desc, e.source_id desc
           limit v_limit
        ) recent
       group by recent.id
       order by accepted_at desc, recent.id desc
       limit v_limit
    )
    select jsonb_build_object('papers', coalesce(
      jsonb_agg(to_jsonb(p) order by s.accepted_at desc, s.id desc), '[]'::jsonb))
      from selected s
      cross join lateral (select * from sciscape_catalog_v1.publications p where p.id = s.id limit 1) p
  );
end
$$;
