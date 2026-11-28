-- Catalog keyword retrieval.
create function sciscape_private.keyword_tags(keywords jsonb)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(distinct lower(trim(regexp_replace(x, '\s+', ' ', 'g')))), '{}')
    from jsonb_array_elements_text(coalesce(keywords, '[]'::jsonb)) as term(x)
$$;

create index publications_keyword_tags on sciscape_private.publications
  using gin (sciscape_private.keyword_tags(metadata -> 'keywords'));

create function sciscape_private.catalog_stemmed_text(metadata jsonb)
returns tsvector
language sql
immutable
set search_path = ''
as $$
  select setweight(to_tsvector('english', coalesce(metadata ->> 'title', '')), 'A')
    || setweight(jsonb_to_tsvector('english', coalesce(metadata -> 'keywords', '[]'::jsonb), '["string"]'::jsonb), 'B')
    || setweight(to_tsvector('english', coalesce(metadata ->> 'abstract', '')), 'C')
$$;

create index publications_stemmed_text on sciscape_private.publications
  using gin (sciscape_private.catalog_stemmed_text(metadata));

-- Pick a page before fetching display metadata, within one database request.
create function sciscape_worker_v1.search_catalog(p jsonb)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  result jsonb;
  scope_ctes text := '';
  scope_filter text := '';
  provenance text := '';
begin
  -- Select the indexed input relation before PostgreSQL plans the search.
  -- Only these SQL literals are formatted. Bound parameters carry all input.
  if p ->> 'campaign' is not null then
    scope_ctes := $scope$, campaign_scope as materialized (
    select * from sciscape_private.campaign_search_scope($1 ->> 'campaign')
  ), scope_papers as materialized (
    select c.source_id as id
    from campaign_scope scope
    join sciscape_private.citations c on c.target_key = any(scope.target_keys)
    union
    select pub.id
    from campaign_scope scope cross join lateral jsonb_array_elements(scope.categories) category
    join sciscape_private.publications pub on pub.metadata -> 'categories' @> jsonb_build_array(category)
    where coalesce($1 ->> 'membership', 'all') <> 'contributions'
  )$scope$;
    scope_filter := $filters$      and pub.id in (select id from scope_papers)
      and not (
        coalesce(pub.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
        or coalesce(pub.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb
        or coalesce(pub.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb
      )$filters$;
    provenance := $matches$ ||
      jsonb_build_object('campaign_matches', jsonb_build_object(
        'subjects', coalesce((
          select jsonb_agg(cat order by cat ->> 'scheme', cat ->> 'code')
          from campaign_scope scope cross join lateral jsonb_array_elements(scope.categories) cat
          where d.categories @> jsonb_build_array(cat)
        ), '[]'::jsonb),
        'cited_campaigns', coalesce((
          select jsonb_agg(jsonb_build_object('id', matched.id, 'title', matched.title, 'canonical_id', matched.canonical_id) order by matched.id)
          from (
            select distinct i.id, i.title, i.canonical_id
            from campaign_scope scope
            join sciscape_private.citations c on c.source_id = d.id and c.target_key = any(scope.target_keys)
            join sciscape_private.campaign_identities i
              on c.target_key like 'sci:sha256:%' and i.id = substr(c.target_key, 12)
          ) matched
        ), '[]'::jsonb)
      ))$matches$;
  end if;

  execute format($search$
  with args as (
    select nullif(left($1 ->> 'q', 300), '') as q,
           -- Retired sort names are aliases, not separate ranking modes.
           case coalesce($1 ->> 'sort', 'latest')
             when 'cited24h' then 'cited'
             when 'cited48h' then 'cited'
             when 'cited7d' then 'cited'
             when 'upvoted' then 'rated'
             else coalesce($1 ->> 'sort', 'latest') end as sort,
           ($1 ->> 'since')::timestamptz as since,
           coalesce(($1 ->> 'asOf')::timestamptz, now()) as as_of,
           greatest(1, least(100, coalesce(($1 ->> 'pageSize')::integer, 20))) as page_size,
           $1 ->> 'prefix' as prefix,
           $1 ->> 'scheme' as scheme,
           $1 ->> 'code' as code,
           $1 ->> 'key' as key_x,
           -- Older workers send a domain ID on its own.
           coalesce($1 ->> 'account', 'domain:' || ($1 ->> 'domain')) as account,
           lower(left($1 ->> 'publisher', 80)) as publisher,
           array(select jsonb_array_elements_text(coalesce($1 -> 'tags', '[]'))) as tags,
           ($1 #>> '{after,accepted_at}')::timestamptz as after_date,
           $1 #>> '{after,id}' as after_id,
           coalesce(($1 #>> '{after,count}')::bigint, 0) as after_count
  ), query as (
    select args.*, websearch_to_tsquery('simple', q) as exact_query,
           websearch_to_tsquery('english', q) as stemmed_query
    from args
  )%1$s, eligible as not materialized (
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata
    from sciscape_private.publications pub
    join sciscape_private.visible_catalog visible on visible.id = pub.id
    cross join query a
    where pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
%2$s
      and (a.prefix is null or starts_with(pub.id, a.prefix))
      and (a.key_x is null or pub.key_x = a.key_x)
      and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
        @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
      and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
      and (a.account is null or exists (
        select 1 from sciscape_private.admission_claims ac
        join sciscape_private.account_claims c on c.id = ac.claim_id
        where ac.publication_id = pub.id
          and strpos(a.account, ':') > 1
          and c.account_type = split_part(a.account, ':', 1)
          and c.account_id = substr(a.account, strpos(a.account, ':') + 1)))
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
      round(1000000000::numeric * (
        ts_rank(e.search_text, a.exact_query, 32)::numeric +
        ts_rank(sciscape_private.catalog_stemmed_text(e.metadata), a.stemmed_query, 32)::numeric
      ))::bigint as relevance
    from eligible e cross join query a
    where a.q is not null and (e.search_text @@ a.exact_query
       or sciscape_private.catalog_stemmed_text(e.metadata) @@ a.stemmed_query)
  ), candidates as (
    select m.* from matches m cross join query a where a.q is not null
    union all
    select e.id, e.accepted_at, 0::bigint from eligible e cross join query a
    where a.q is null and a.sort <> 'latest'
    union all
    select n.id, n.accepted_at, 0::bigint from query a
    cross join lateral (
      select e.id, e.accepted_at from eligible e
      where a.after_date is null or (e.accepted_at, e.id) < (a.after_date, a.after_id)
      order by e.accepted_at desc, e.id desc limit (select page_size + 1 from query)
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
      select count(distinct c.source_id) as n from sciscape_private.citations c
      join sciscape_private.visible_catalog v on v.id = c.source_id
      where a.sort = 'cited'
        and c.target_key = 'sci:sha256:' || m.id
        and v.accepted_at <= a.as_of
    ) c on true
  ), page as materialized (
    select r.* from ranked r cross join query a
    where a.after_date is null or (r.sort_value, r.accepted_at, r.id) < (a.after_count, a.after_date, a.after_id)
    order by r.sort_value desc, r.accepted_at desc, r.id desc
    limit (select page_size + 1 from query)
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('id', d.id, 'public_key', d.public_key, 'title', d.title, 'abstract', d.abstract,
      'categories', d.categories, 'keywords', d.keywords, 'display', d.display, 'accepted_at', d.accepted_at,
      'proven_at', d.proven_at, 'admission_accounts', d.admission_accounts, 'current_accounts', d.current_accounts,
      'publisher_names', d.publisher_names, 'revoked', d.revoked, 'descriptors', d.descriptors,
      'citing_publications', d.citing_publications, 'upvotes', d.upvotes, 'downvotes', d.downvotes,
      'sort_value', page.sort_value)%3$s
    order by page.sort_value desc, page.accepted_at desc, page.id desc), '[]'::jsonb)
  from page
  cross join lateral (
    select * from sciscape_catalog_v1.publications d where d.id = page.id offset 0
  ) d
$search$, scope_ctes, scope_filter, provenance)
  into result using p;
  return result;
end
$$;
