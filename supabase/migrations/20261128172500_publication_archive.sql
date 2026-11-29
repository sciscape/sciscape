-- Archive dates and pages use the same visible catalog as publications and sitemaps.
create function sciscape_worker_v1.publication_archive_days()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(d order by d.day desc), '[]'::jsonb)
    from (
      select (v.accepted_at at time zone 'UTC')::date as day, count(*) as count
        from sciscape_private.visible_catalog v
       group by 1
    ) d
$$;

create function sciscape_worker_v1.publication_archive_page(day date, page integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with bounds as (
    select day::timestamp at time zone 'UTC' as start_at,
           (day + 1)::timestamp at time zone 'UTC' as end_at,
           100 as page_size
  ), eligible as materialized (
    select v.id, v.accepted_at
      from sciscape_private.visible_catalog v cross join bounds b
     where v.accepted_at >= b.start_at and v.accepted_at < b.end_at
  ), selected as (
    select e.id, e.accepted_at
      from eligible e
     order by e.accepted_at, e.id
    offset (greatest(page, 1)::bigint - 1) * (select page_size from bounds)
     limit (select page_size from bounds)
  )
  select jsonb_build_object(
    'pages', (n.total + b.page_size - 1) / b.page_size,
    'papers', (select coalesce(jsonb_agg(
                         jsonb_build_object('id', e.id, 'title', p.metadata ->> 'title')
                         order by e.accepted_at, e.id), '[]'::jsonb)
                 from selected e join sciscape_private.publications p on p.id = e.id)
  ) from (select count(*) as total from eligible) n cross join bounds b
$$;

revoke all on function sciscape_worker_v1.publication_archive_days(),
  sciscape_worker_v1.publication_archive_page(date, integer) from public, anon, authenticated, service_role;
grant execute on function sciscape_worker_v1.publication_archive_days(),
  sciscape_worker_v1.publication_archive_page(date, integer) to anon, authenticated, service_role;
