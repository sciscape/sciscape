-- Catalog retrieval. Embeddings are derived from public signed metadata.
create schema if not exists extensions;
create extension if not exists vector with schema extensions;

create table sciscape_private.search_embeddings (
  publication_id text collate "C" primary key references sciscape_private.publications (id) on delete cascade,
  embedding extensions.vector(384) not null
);
alter table sciscape_private.search_embeddings enable row level security;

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

-- Embedding jobs are operator-side. The input and model must match the Worker.
create function sciscape_private.search_embedding_input()
returns table (id text, input text)
language sql
stable
set search_path = ''
as $$
  select p.id, left(concat_ws(E'\n', p.metadata ->> 'title',
      array_to_string(sciscape_private.keyword_tags(p.metadata -> 'keywords'), ', '),
      p.metadata ->> 'abstract'), 1800)
  from sciscape_private.publications p
  join sciscape_private.visible_catalog v on v.id = p.id
  where not exists (select 1 from sciscape_private.search_embeddings e where e.publication_id = p.id)
  order by p.accepted_at desc, p.id
$$;

-- Pick a page before fetching display metadata, within one database request.
create function sciscape_worker_v1.search_catalog(p jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with args as (
    select nullif(left(p ->> 'q', 300), '') as q,
           coalesce(p ->> 'sort', 'latest') as sort,
           (p ->> 'since')::timestamptz as since,
           coalesce((p ->> 'asOf')::timestamptz, now()) as as_of,
           p ->> 'prefix' as prefix,
           p ->> 'scheme' as scheme,
           p ->> 'code' as code,
           p ->> 'key' as key_x,
           p ->> 'domain' as domain,
           lower(left(p ->> 'publisher', 80)) as publisher,
           array(select jsonb_array_elements_text(coalesce(p -> 'tags', '[]'))) as tags,
           (p ->> 'embedding')::extensions.vector(384) as embedding,
           (p #>> '{after,accepted_at}')::timestamptz as after_date,
           p #>> '{after,id}' as after_id,
           coalesce((p #>> '{after,count}')::bigint, 0) as after_count
  ), query as (
    select args.*, websearch_to_tsquery('simple', q) as exact_query,
           websearch_to_tsquery('english', q) as stemmed_query
    from args
  ), eligible as not materialized (
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata
    from sciscape_private.publications pub
    join sciscape_private.visible_catalog visible on visible.id = pub.id
    cross join query a
    where pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
      and (a.prefix is null or starts_with(pub.id, a.prefix))
      and (a.key_x is null or pub.key_x = a.key_x)
      and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
        @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
      and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
      and (a.domain is null or exists (
        select 1 from sciscape_private.admission_claims ac
        join sciscape_private.account_claims c on c.id = ac.claim_id
        where ac.publication_id = pub.id and c.account_type = 'domain' and c.account_id = a.domain))
      and (a.publisher is null or exists (
        select 1 from sciscape_catalog_v1.publications display
        where display.id = pub.id and (
          exists (select 1 from jsonb_array_elements(display.publisher_names) n
                  where strpos(lower(n ->> 'name'), a.publisher) > 0)
          or exists (select 1 from jsonb_array_elements(display.admission_accounts || display.current_accounts) c
                  where c ->> 'type' = 'domain' and strpos(c ->> 'id', a.publisher) > 0)
        )))
  ), lex as (
    select e.id, e.accepted_at,
      row_number() over (order by
        ts_rank(e.search_text, a.exact_query) desc,
        ts_rank(sciscape_private.catalog_stemmed_text(e.metadata), a.stemmed_query) desc,
        e.accepted_at desc, e.id desc) as rank
    from eligible e cross join query a
    where a.q is not null and (e.search_text @@ a.exact_query
       or sciscape_private.catalog_stemmed_text(e.metadata) @@ a.stemmed_query)
  ), semantic as (
    select e.id, e.accepted_at, row_number() over (order by
      v.embedding operator(extensions.<=>) a.embedding, e.id) as rank
    from query a join sciscape_private.search_embeddings v on a.q is not null and a.embedding is not null
    join eligible e on e.id = v.publication_id
    where (v.embedding operator(extensions.<=>) a.embedding) <= 0.55
    order by rank limit 200
  ), matches as (
    select coalesce(l.id, s.id) as id, coalesce(l.accepted_at, s.accepted_at) as accepted_at,
           round(1000000000 * (coalesce(2.0 / (60 + l.rank), 0) +
                               coalesce(1.0 / (60 + s.rank), 0)))::bigint as relevance
    from lex l full join semantic s using (id)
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
      order by e.accepted_at desc, e.id desc limit 21
    ) n
    where a.q is null and a.sort = 'latest'
  ), ranked as (
    select m.*, case a.sort
      when 'relevance' then m.relevance
      when 'rated' then coalesce(v.vote_score, 0)
      when 'upvoted' then coalesce(v.upvotes, 0)
      else coalesce(c.n, 0)
    end as sort_value
    from candidates m cross join query a
    left join sciscape_private.vote_counts v on a.sort in ('rated', 'upvoted') and v.publication_id = m.id
    left join lateral (
      select count(distinct c.source_id) as n from sciscape_private.citations c
      join sciscape_private.visible_catalog v on v.id = c.source_id
      where a.sort in ('cited', 'cited24h', 'cited48h', 'cited7d')
        and c.target_key = 'sci:sha256:' || m.id
        and v.accepted_at >= case a.sort
          when 'cited24h' then a.as_of - interval '24 hours'
          when 'cited48h' then a.as_of - interval '48 hours'
          when 'cited7d' then a.as_of - interval '7 days'
          else '-infinity'::timestamptz end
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

-- Match the managed schema grants for objects created after initial setup.
revoke all on table sciscape_private.search_embeddings from public, anon, authenticated, service_role, sciscape_operator;
revoke all on function sciscape_private.keyword_tags(jsonb),
  sciscape_private.catalog_stemmed_text(jsonb),
  sciscape_private.search_embedding_input() from public, anon, authenticated, service_role;
revoke all on function sciscape_worker_v1.search_catalog(jsonb) from public;
grant execute on function sciscape_worker_v1.search_catalog(jsonb) to anon, authenticated, service_role;
grant select on table sciscape_private.search_embeddings to sciscape_operator;
create policy operator_read on sciscape_private.search_embeddings for select to sciscape_operator using (true);
