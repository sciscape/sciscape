-- Feed unscoped account searches from their distinct publication IDs.
create or replace function sciscape_private.search_catalog_unscoped(p jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with args as (
    select nullif(left(p ->> 'q', 300), '') as q,
           -- Retired sort names are aliases, not separate ranking modes.
           case coalesce(p ->> 'sort', 'latest')
             when 'cited24h' then 'cited'
             when 'cited48h' then 'cited'
             when 'cited7d' then 'cited'
             when 'upvoted' then 'rated'
             else coalesce(p ->> 'sort', 'latest') end as sort,
           (p ->> 'since')::timestamptz as since,
           coalesce((p ->> 'asOf')::timestamptz, now()) as as_of,
           p ->> 'prefix' as prefix,
           p ->> 'scheme' as scheme,
           p ->> 'code' as code,
           p ->> 'key' as key_x,
           coalesce((p ->> 'papers_only')::boolean, false) as papers_only,
           -- Older workers send a domain ID on its own.
           coalesce(p ->> 'account', 'domain:' || (p ->> 'domain')) as account,
           lower(left(p ->> 'publisher', 80)) as publisher,
           array(select jsonb_array_elements_text(coalesce(p -> 'tags', '[]'))) as tags,
           (p #>> '{after,accepted_at}')::timestamptz as after_date,
           p #>> '{after,id}' as after_id,
           coalesce((p #>> '{after,count}')::bigint, 0) as after_count
  ), query as (
    select args.*, websearch_to_tsquery('simple', q) as exact_query,
           websearch_to_tsquery('english', q) as stemmed_query
    from args
  ), current_account_keys as materialized (
    -- Resolve current claims once per search using the same rules as the byline.
    select distinct c.key_x
      from args a
      join sciscape_private.current_account_claims c
        on c.account_type = split_part(a.account, ':', 1)
       and c.account_id = substr(a.account, strpos(a.account, ':') + 1)
     where strpos(a.account, ':') > 1
  ), account_publications as materialized (
    -- Combine current and historical membership once. UNION removes duplicate
    -- admissions and can spill when the account has many publications.
    select pub.id
      from current_account_keys k
      join sciscape_private.publications pub on pub.key_x = k.key_x
     where pub.accepted_at is not null
    union
    select ac.publication_id
      from args a
      join sciscape_private.account_claims c
        on c.account_type = split_part(a.account, ':', 1)
       and c.account_id = substr(a.account, strpos(a.account, ':') + 1)
      join sciscape_private.admission_claims ac on ac.claim_id = c.id
     where strpos(a.account, ':') > 1
  ), account_scope as not materialized (
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata, pub.key_x
      from args a
      join sciscape_private.publications pub on a.account is null
    union all
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata, pub.key_x
      from account_publications ap
      join sciscape_private.publications pub on pub.id = ap.id
  ), eligible as not materialized (
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata
    from account_scope pub
    cross join query a
    where pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
      and (not a.papers_only or (
        not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
        and not sciscape_private.is_workflow_categories(pub.metadata -> 'categories')
        and not coalesce(pub.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
        and not sciscape_private.is_landscape_submission_categories(pub.metadata -> 'categories')
      ))
      and (a.prefix is null or starts_with(pub.id, a.prefix))
      and (a.key_x is null or pub.key_x = a.key_x)
      and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
        @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
      and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
      and (a.publisher is null or exists (
        select 1 from sciscape_catalog_v1.publications display
        where display.id = pub.id and (
          exists (select 1 from jsonb_array_elements(display.publisher_names) n
                  where strpos(lower(n ->> 'name'), a.publisher) > 0)
          or exists (select 1 from jsonb_array_elements(display.admission_accounts || display.current_accounts) c
                  where c ->> 'type' = 'domain' and strpos(c ->> 'id', a.publisher) > 0)
        )))
  ), matches as (
    -- Normalize each text rank to [0, 1), then scale to a safe integer cursor.
    -- Scores depend only on this paper and query, never on other visible papers.
    select e.id, e.accepted_at,
      case when a.sort = 'relevance' then
        round(1000000000::numeric * (
          ts_rank(e.search_text, a.exact_query, 32)::numeric +
          ts_rank(coalesce((select v.stemmed_text from sciscape_private.catalog_search_vectors v
                              where v.publication_id = e.id),
                           sciscape_private.catalog_stemmed_text(e.metadata)), a.stemmed_query, 32)::numeric
        ))::bigint
      else 0::bigint end as relevance
    from eligible e
    join sciscape_private.visible_catalog visible on visible.id = e.id
    cross join query a
    where a.q is not null and (e.search_text @@ a.exact_query
       or sciscape_private.catalog_stemmed_text(e.metadata) @@ a.stemmed_query)
  ), candidates as (
    select m.* from matches m cross join query a where a.q is not null
    union all
    select n.id, n.accepted_at, 0::bigint from query a
    cross join lateral (
      select e.id, e.accepted_at
      from eligible e
      join sciscape_private.visible_catalog visible on visible.id = e.id
      where a.q is null and a.sort <> 'latest'
      offset 0
    ) n
    where a.q is null and a.sort <> 'latest'
    union all
    select n.id, n.accepted_at, 0::bigint from query a
    cross join lateral (
      select e.id, e.accepted_at from eligible e
      where (a.after_date is null or (e.accepted_at, e.id) < (a.after_date, a.after_id))
        -- Keep the visibility check inside the date-ordered index scan.
        and exists (
          select 1 from sciscape_private.visible_catalog visible where visible.id = e.id
          offset 0
        )
      order by e.accepted_at desc, e.id desc limit 21
    ) n
    where a.q is null and a.sort = 'latest'
  ), ranked as (
    select m.*, case a.sort
      when 'relevance' then m.relevance
      when 'rated' then coalesce(v.vote_score, 0)
      else coalesce(c.n, 0)
    end as sort_value
    from candidates m cross join query a
    left join sciscape_private.vote_counts v on a.sort = 'rated' and v.publication_id = m.id
    left join lateral (
      select count(*) as n from sciscape_private.citation_edges e
      where a.sort = 'cited'
        and e.target_id = m.id
        and e.source_accepted_at <= a.as_of
    ) c on true
  ), page as materialized (
    select r.* from ranked r cross join query a
    where a.after_date is null or (r.sort_value, r.accepted_at, r.id) < (a.after_count, a.after_date, a.after_id)
    order by r.sort_value desc, r.accepted_at desc, r.id desc
    limit 21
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
