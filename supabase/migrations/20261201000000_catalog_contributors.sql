-- Unique publisher accounts across the paper catalog, independent of feed filters.
-- Aggregate to one JSON value so PostgREST's row limit cannot truncate the list.
create function sciscape_worker_v1.catalog_contributors()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with papers as materialized (
    select v.id, v.key_x
      from sciscape_private.visible_catalog v
      join sciscape_private.publications p on p.id = v.id
     where not sciscape_private.is_campaign_categories(p.metadata -> 'categories')
       and not sciscape_private.is_workflow_categories(p.metadata -> 'categories')
       and not coalesce(p.metadata -> 'categories', '[]'::jsonb)
         @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
  ), claims as (
    select c.id from sciscape_private.current_account_claims c
     where c.key_x in (select key_x from papers)
    union
    select ac.claim_id from sciscape_private.admission_claims ac
      join papers p on p.id = ac.publication_id
  ), names as (
    select c.*,
           case when c.invalidated_at is null
                     and not exists (select 1 from sciscape_private.revocations r where r.key_x = c.key_x)
                then nullif(convert_from(c.claim, 'UTF8')::jsonb ->> 'name', '') end as name
      from claims s join sciscape_private.account_claims c on c.id = s.id
     where c.account_type in ('domain', 'github', 'huggingface')
  ), publishers as (
    select distinct on (account_type, account_id) account_type, account_id, name
      from names
     order by account_type, account_id, (name is not null) desc,
              (expires_at > now()) desc, checked_at desc, id desc
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'account', jsonb_build_object('type', account_type, 'id', account_id), 'name', name
  ) order by lower(coalesce(name, account_id)), account_type, account_id), '[]'::jsonb)
  from publishers
$$;

comment on function sciscape_worker_v1.catalog_contributors() is
  'Distinct current or admission publisher accounts with public research papers; declared names are display labels, not proof of authorship.';

revoke all on function sciscape_worker_v1.catalog_contributors() from public, anon, authenticated, service_role;
grant execute on function sciscape_worker_v1.catalog_contributors() to anon, authenticated, service_role;
