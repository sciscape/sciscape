insert into sciscape_private.settings (key, value) values
  ('onboarding_campaign', '{"id": "7ef3d5e0d8a4339e1a9dd1941c71a4d0adccfd44d20044c0f1a23e334e7b141e"}')
on conflict (key) do nothing;

-- Resolve the operator's recommendation against the current public catalog.
create function sciscape_worker_v1.campaign_recommendation()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', campaign.id,
    'title', campaign.metadata ->> 'title',
    'abstract', coalesce(campaign.metadata ->> 'abstract', '')
  )
  from sciscape_private.campaign_canonical configured
  join sciscape_private.visible_campaigns campaign on campaign.id = configured.canonical_id
  where configured.id = (sciscape_private.setting('onboarding_campaign') ->> 'id')
    and not exists (
      select 1 from sciscape_private.campaign_supersessions s
      where s.older_id in (configured.id, campaign.id)
    )
$$;

revoke all on function sciscape_worker_v1.campaign_recommendation() from public, anon, authenticated, service_role;
grant execute on function sciscape_worker_v1.campaign_recommendation() to anon, authenticated, service_role;

notify pgrst, 'reload schema';
