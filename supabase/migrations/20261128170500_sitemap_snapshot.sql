-- Return each sitemap shard as one PostgREST row from a consistent catalog snapshot.
create function sciscape_worker_v1.sitemap_snapshot(part integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(entry order by entry.accepted_at, entry.id), '[]'::jsonb)
    from sciscape_private.sitemap_entries(part, 50000) entry
$$;

revoke all on function sciscape_worker_v1.sitemap_snapshot(integer) from public, anon, authenticated, service_role;
grant execute on function sciscape_worker_v1.sitemap_snapshot(integer) to anon, authenticated, service_role;
