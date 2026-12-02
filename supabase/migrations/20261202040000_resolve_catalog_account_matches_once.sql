-- The contributor link lands here. Keep its indexed account joins separate
-- from the general search plan, which relies on date and text indexes.
create function sciscape_private.search_catalog_latest_account(p jsonb)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with args as (
    select coalesce(p ->> 'account', 'domain:' || (p ->> 'domain')) as account,
           (p ->> 'since')::timestamptz as since,
           coalesce((p ->> 'asOf')::timestamptz, now()) as as_of,
           coalesce((p ->> 'papers_only')::boolean, false) as papers_only,
           (p #>> '{after,accepted_at}')::timestamptz as after_date,
           p #>> '{after,id}' as after_id
  ), account_claims as materialized (
    select c.id, c.key_x
      from args a
      join sciscape_private.account_claims c
        on c.account_type = split_part(a.account, ':', 1)
       and c.account_id = substr(a.account, strpos(a.account, ':') + 1)
     where strpos(a.account, ':') > 1
  ), current_keys as (
    select distinct c.key_x
      from account_claims a
      join sciscape_private.current_account_claims c on c.id = a.id
  ), account_publications as (
    -- UNION deduplicates matches from renewed claims and current signing keys.
    select pub.id
      from current_keys k
      join sciscape_private.publications pub on pub.key_x = k.key_x
     where pub.accepted_at is not null
    union
    select ac.publication_id
      from account_claims a
      join sciscape_private.admission_claims ac on ac.claim_id = a.id
  ), page as materialized (
    select pub.id, pub.accepted_at
      from account_publications ap
      join sciscape_private.publications pub on pub.id = ap.id
      cross join args a
     where pub.accepted_at <= a.as_of
       and (a.since is null or pub.accepted_at >= a.since)
       and (a.after_date is null or (pub.accepted_at, pub.id) < (a.after_date, a.after_id))
       and (not a.papers_only or (
         not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
         and not sciscape_private.is_workflow_categories(pub.metadata -> 'categories')
         and not coalesce(pub.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
         and not sciscape_private.is_landscape_submission_categories(pub.metadata -> 'categories')
       ))
       and exists (select 1 from sciscape_private.visible_catalog visible where visible.id = pub.id)
     order by pub.accepted_at desc, pub.id desc
     limit 21
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('id', d.id, 'public_key', d.public_key, 'title', d.title, 'abstract', d.abstract,
      'categories', d.categories, 'keywords', d.keywords, 'display', d.display, 'accepted_at', d.accepted_at,
      'proven_at', d.proven_at, 'admission_accounts', d.admission_accounts, 'current_accounts', d.current_accounts,
      'publisher_names', d.publisher_names, 'revoked', d.revoked, 'descriptors', d.descriptors,
      'citing_publications', d.citing_publications, 'upvotes', d.upvotes, 'downvotes', d.downvotes,
      'sort_value', 0::bigint)
    order by page.accepted_at desc, page.id desc), '[]'::jsonb)
  from page
  cross join lateral (
    select * from sciscape_catalog_v1.publications d where d.id = page.id offset 0
  ) d
$$;

revoke all on function sciscape_private.search_catalog_latest_account(jsonb) from public, anon, authenticated, service_role;

-- Pick a page before fetching display metadata, within one database request.
create or replace function sciscape_worker_v1.search_catalog(p jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if nullif(btrim(p ->> 'campaign'), '') is not null then
    return sciscape_private.search_catalog_scoped(p);
  end if;
  if coalesce(p ->> 'account', 'domain:' || (p ->> 'domain')) is not null
     and coalesce(p ->> 'sort', 'latest') = 'latest'
     and nullif(left(p ->> 'q', 300), '') is null
     and p ->> 'prefix' is null and p ->> 'scheme' is null and p ->> 'key' is null
     and p ->> 'publisher' is null and coalesce(p -> 'tags', '[]'::jsonb) = '[]'::jsonb
     and coalesce((p #>> '{after,count}')::bigint, 0) = 0 then
    return sciscape_private.search_catalog_latest_account(p);
  end if;
  return sciscape_private.search_catalog_unscoped(p);
end
$$;
