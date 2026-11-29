-- Resolve search chip labels without loading field counts or campaign trees.
create function sciscape_worker_v1.campaign_scope(p_scope text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select case
    when p_scope ~ '^[0-9a-f]{64}$' then (
      select jsonb_build_object(
        'label', coalesce(nullif(p.metadata ->> 'title', ''), cc.metadata ->> 'title', ''),
        'canonical_id', cc.canonical_id
      )
        from sciscape_private.campaign_canonical cc
        join sciscape_private.publications p on p.id = cc.canonical_id
       where cc.id = p_scope
    )
    else (
      select jsonb_build_object('label', f.name, 'canonical_id', null)
        from sciscape_private.campaign_fields f
       where f.slug = p_scope
    )
  end
$$;

revoke all on function sciscape_worker_v1.campaign_scope(text) from public, anon, authenticated, service_role;
grant execute on function sciscape_worker_v1.campaign_scope(text) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
