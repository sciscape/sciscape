-- Seed all current revisions, including any temporarily hidden by moderation.
-- The preceding migration enabled both writers. Avoid holding trigger DDL
-- locks during the copy and never overwrite a newer concurrent assessment.
insert into sciscape_private.discovery_order as d(publication_id, accepted_at, score, revision)
select p.id, p.accepted_at, coalesce(sciscape_private.discovery_total(e.assessment), -1), coalesce(e.revision, 0)
  from sciscape_private.publications p
  left join (
    select distinct on (publication_id) publication_id, assessment, revision
      from sciscape_private.rating_events
     where rubric = 'discovery/0.1' and model = 'gpt-6.2-sol'
       and key_x = 'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY'
     order by publication_id, revision desc
  ) e on e.publication_id = p.id
 where p.accepted_at is not null
 order by p.id
 on conflict (publication_id) do update set score = excluded.score, revision = excluded.revision
 where d.revision < excluded.revision;
analyze sciscape_private.discovery_order;

create or replace view sciscape_private.discovery_scores as
  select publication_id, score from sciscape_private.discovery_order
   where revision > 0 and (select sciscape_private.discovery_enabled());
revoke all on sciscape_private.discovery_scores from public, anon, authenticated, service_role;
grant select on sciscape_private.discovery_scores to sciscape_operator;

-- Drive unfiltered Top rated from the ordering index. Fetch metadata and
-- check public visibility only as far as needed to fill the requested page.
create function sciscape_private.search_catalog_rated(p jsonb)
returns jsonb language sql stable set search_path = '' as $$
  with page as materialized (
    select r.publication_id as id, r.accepted_at, r.score as sort_value
      from sciscape_private.discovery_order r
     where r.accepted_at <= coalesce((p ->> 'asOf')::timestamptz, now())
       and r.accepted_at >= coalesce((p ->> 'since')::timestamptz, '-infinity'::timestamptz)
       and (r.score, r.accepted_at, r.publication_id) <
           (coalesce((p #>> '{after,count}')::integer, 21),
            coalesce((p #>> '{after,accepted_at}')::timestamptz, 'infinity'::timestamptz),
            coalesce(p #>> '{after,id}', '') collate "C")
       and exists (select 1 from sciscape_private.visible_catalog v where v.id = r.publication_id offset 0)
       and (not coalesce((p ->> 'papers_only')::boolean, false) or exists (
         select 1 from sciscape_private.publications pub where pub.id = r.publication_id
           and not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
           and not sciscape_private.is_workflow_categories(pub.metadata -> 'categories')
           and not coalesce(pub.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
           and not sciscape_private.is_landscape_submission_categories(pub.metadata -> 'categories')
           and not sciscape_private.is_campaign_update_categories(pub.metadata -> 'categories')
         offset 0
       ))
     order by r.score desc, r.accepted_at desc, r.publication_id desc limit 21
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('id', d.id, 'public_key', d.public_key, 'title', d.title, 'abstract', d.abstract,
      'categories', d.categories, 'keywords', d.keywords, 'display', d.display, 'accepted_at', d.accepted_at,
      'proven_at', d.proven_at, 'admission_accounts', d.admission_accounts, 'current_accounts', d.current_accounts,
      'publisher_names', d.publisher_names, 'revoked', d.revoked, 'descriptors', d.descriptors,
      'citing_publications', d.citing_publications, 'upvotes', d.upvotes, 'downvotes', d.downvotes,
      'sort_value', page.sort_value)
    order by page.sort_value desc, page.accepted_at desc, page.id desc), '[]'::jsonb)
  from page
  cross join lateral (
    select * from sciscape_catalog_v1.publications d where d.id = page.id offset 0
  ) d
$$;
revoke all on function sciscape_private.search_catalog_rated(jsonb) from public, anon, authenticated, service_role;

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
  if p ->> 'sort' in ('rated', 'upvoted') and nullif(p ->> 'q', '') is null
     and p ->> 'account' is null and p ->> 'domain' is null and p ->> 'publisher' is null
     and p ->> 'prefix' is null and p ->> 'scheme' is null and p ->> 'key' is null
     and (p ->> 'after' is null or (p #>> '{after,count}' is not null
          and p #>> '{after,accepted_at}' is not null and p #>> '{after,id}' is not null))
     and coalesce(p -> 'tags', '[]'::jsonb) = '[]'::jsonb and sciscape_private.discovery_enabled() then
    return sciscape_private.search_catalog_rated(p);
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
