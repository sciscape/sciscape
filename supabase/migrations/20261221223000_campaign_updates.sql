-- Support signed sciscape:campaign-update publications from a campaign's own key.

create or replace function sciscape_private.is_campaign_update_categories(p_categories jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_categories, '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign-update"}]'::jsonb
$$;

drop index sciscape_private.citation_edges_target_papers;
alter table sciscape_private.citation_edges
  drop column source_is_paper,
  add column source_is_campaign_update boolean not null default false,
  add column source_is_paper boolean generated always as (not source_is_campaign and not source_is_workflow and not source_is_campaign_update) stored;
alter table sciscape_private.citation_edges
  alter column source_is_campaign_update drop default;
create index citation_edges_target_papers on sciscape_private.citation_edges (target_id, source_accepted_at desc, source_id desc) where source_is_paper;

create or replace function sciscape_private.refresh_citation_edges(p_sources text[])
returns void
language plpgsql
security definer
set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
begin
  if cardinality(p_sources) = 0 then
    return;
  end if;
  if p_sources is null then
    perform pg_advisory_xact_lock(hashtextextended('sciscape:citation_edges', 0));
  else
    -- NO KEY UPDATE is compatible with foreign key checks on citations.
    perform p.id from sciscape_private.publications p
     where p.id = any(p_sources) order by p.id for no key update;
  end if;
  if p_sources is not null and not exists (
    select 1 from sciscape_private.citations c
     where c.source_id = any(p_sources) and c.target_key like 'sci:sha256:%'
  ) then
    -- Admissions with no digest citations need no source visibility lookup.
    -- This also removes stale edges when a source loses its final citation.
    delete from sciscape_private.citation_edges e where e.source_id = any(p_sources);
    return;
  end if;

  with sources as materialized (
    select v.id, v.accepted_at,
           (coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
             or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb) as is_campaign,
           coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb as is_workflow,
           coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign-update"}]'::jsonb as is_campaign_update
      from sciscape_private.visible_catalog v
      join sciscape_private.publications p on p.id = v.id
     where p_sources is null or v.id = any(p_sources)
  ), fresh as materialized (
    select distinct substr(c.target_key, 12) as target_id, s.id as source_id,
           s.accepted_at, s.is_campaign, s.is_workflow, s.is_campaign_update
      from sources s
      join sciscape_private.citations c on c.source_id = s.id
     where c.target_key like 'sci:sha256:%'
  ), removed as (
    delete from sciscape_private.citation_edges e
     where (p_sources is null or e.source_id = any(p_sources))
       and not exists (select 1 from fresh f where f.target_id = e.target_id and f.source_id = e.source_id)
  )
  insert into sciscape_private.citation_edges as e (target_id, source_id, source_accepted_at, source_is_campaign, source_is_workflow, source_is_campaign_update)
  select f.target_id, f.source_id, f.accepted_at, f.is_campaign, f.is_workflow, f.is_campaign_update
    from fresh f
   where not exists (select 1 from sciscape_private.citation_edges o
                      where o.target_id = f.target_id and o.source_id = f.source_id
                        and (o.source_accepted_at, o.source_is_campaign, o.source_is_workflow, o.source_is_campaign_update)
                            = (f.accepted_at, f.is_campaign, f.is_workflow, f.is_campaign_update))
  on conflict (target_id, source_id) do update
     set source_accepted_at = excluded.source_accepted_at,
         source_is_campaign = excluded.source_is_campaign,
         source_is_workflow = excluded.source_is_workflow,
         source_is_campaign_update = excluded.source_is_campaign_update
   where (e.source_accepted_at, e.source_is_campaign, e.source_is_workflow, e.source_is_campaign_update)
         is distinct from (excluded.source_accepted_at, excluded.source_is_campaign, excluded.source_is_workflow, excluded.source_is_campaign_update);
end
$$;

create or replace function sciscape_private.compute_catalog_contributors()
returns table (contributors jsonb, next_expiry timestamptz)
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
       and not sciscape_private.is_landscape_submission_categories(p.metadata -> 'categories')
       and not sciscape_private.is_campaign_update_categories(p.metadata -> 'categories')
  ), current_claims as materialized (
    select c.id, c.expires_at from sciscape_private.current_account_claims c
     where c.key_x in (select key_x from papers) and c.account_type in ('domain', 'github', 'huggingface')
  ), claims as (
    select id from current_claims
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
  ) order by lower(coalesce(name, account_id)), account_type, account_id), '[]'::jsonb),
    (select min(expires_at) from current_claims)
  from publishers
$$;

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
           coalesce((p #>> '{after,count}')::bigint, 0) as after_count,
           not exists (
             select 1 from sciscape_private.citation_edges e
              where e.source_accepted_at > coalesce((p ->> 'asOf')::timestamptz, now())
           ) as citations_live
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
  ), eligible as not materialized (
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata
    from sciscape_private.publications pub
    cross join query a
    where pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
      and (not a.papers_only or (
        not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
        and not sciscape_private.is_workflow_categories(pub.metadata -> 'categories')
        and not coalesce(pub.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
        and not sciscape_private.is_landscape_submission_categories(pub.metadata -> 'categories')
        and not sciscape_private.is_campaign_update_categories(pub.metadata -> 'categories')
      ))
      and (a.prefix is null or starts_with(pub.id, a.prefix))
      and (a.key_x is null or pub.key_x = a.key_x)
      and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
        @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
      and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
      and (a.account is null or pub.key_x in (select key_x from current_account_keys) or exists (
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
      when 'cited' then case when a.citations_live then coalesce(cc.citing_publications, 0) else coalesce(c.n, 0) end
      else 0::bigint
    end as sort_value
    from candidates m cross join query a
    left join sciscape_private.vote_counts v on a.sort = 'rated' and v.publication_id = m.id
    left join sciscape_private.citation_counts_cache cc on a.sort = 'cited' and a.citations_live and cc.target_id = m.id
    left join lateral (
      select count(*) as n from sciscape_private.citation_edges e
      where a.sort = 'cited'
        and not a.citations_live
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

create or replace function sciscape_private.search_catalog_latest_account(p jsonb)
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
         and not sciscape_private.is_campaign_update_categories(pub.metadata -> 'categories')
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

create or replace function sciscape_private.search_catalog_scoped(p jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_scope text := lower(btrim(coalesce(p ->> 'campaign', '')));
  v_contributions_only boolean := coalesce((p ->> 'contributions_only')::boolean, false);
  v_papers_only boolean := coalesce((p ->> 'papers_only')::boolean, false);
  v_max_charters integer := greatest(1, coalesce((sciscape_private.setting('campaign_scope') ->> 'max_charters')::integer, 500));
  v_is_field boolean := false;
  v_charter_ids text[] := '{}'::text[];
  v_subject_keys text[] := '{}'::text[];
  v_newest_ids text[];
  v_result jsonb;
begin
  select exists (select 1 from sciscape_private.campaign_fields f where f.slug = v_scope) into v_is_field;

  if v_is_field then
    if not v_contributions_only then
      select coalesce(array_agg(distinct s.scheme || ':' || s.code_pattern order by s.scheme || ':' || s.code_pattern), '{}'::text[])
        into v_subject_keys
        from sciscape_private.campaign_field_subjects s
       where s.field_slug = v_scope;
    end if;

    -- Use the same effective placements as the directory. A direct digest
    -- scope follows the campaign graph itself.
    with field_charters as materialized (
      select campaign_id from sciscape_private.effective_campaign_fields
      where field_slug = v_scope
    ), expanded as (
      select campaign_id as id from field_charters
      union
      select eq.alias_id
        from field_charters fc
        join sciscape_private.campaign_equivalents eq on eq.canonical_id = fc.campaign_id
    )
    select coalesce(array_agg(id order by id), '{}'::text[])
      into v_charter_ids
      from expanded;

  elsif v_scope ~ '^[0-9a-f]{64}$' then
    v_charter_ids := sciscape_private.campaign_branch_charters(v_scope);

    if v_charter_ids is null then
      raise exception using errcode = 'P0002', message = 'unknown campaign scope';
    end if;
  else
    raise exception using errcode = 'P0002', message = 'unknown campaign scope';
  end if;

  if coalesce(cardinality(v_charter_ids), 0) > v_max_charters then
    raise exception using errcode = '54000', message = 'campaign scope exceeds maximum reachable charters';
  end if;

  if coalesce(cardinality(v_charter_ids), 0) = 0 and coalesce(cardinality(v_subject_keys), 0) = 0 then
    return '[]'::jsonb;
  end if;

  -- A common field usually fills a newest-first page near the start of
  -- the admission index. Try a bounded prefix, then use exact full membership
  -- for sparse fields, text queries, and alternate sorts.
  if v_is_field and cardinality(v_subject_keys) > 0
     and coalesce(p ->> 'sort', 'latest') = 'latest'
     and nullif(left(p ->> 'q', 300), '') is null
     and p ->> 'prefix' is null and p ->> 'scheme' is null and p ->> 'key' is null
     and p ->> 'account' is null and p ->> 'domain' is null
     and p ->> 'publisher' is null and coalesce(p -> 'tags', '[]'::jsonb) = '[]'::jsonb
     and coalesce((p #>> '{after,count}')::bigint, 0) = 0 then
    with recent as materialized (
      select pub.id, pub.accepted_at, pub.metadata -> 'categories' as categories
        from sciscape_private.publications pub
       where pub.accepted_at between coalesce((p ->> 'since')::timestamptz, '-infinity'::timestamptz)
         and least(coalesce((p ->> 'asOf')::timestamptz, now()),
                   coalesce((p #>> '{after,accepted_at}')::timestamptz, 'infinity'::timestamptz))
         and (p #>> '{after,accepted_at}' is null or
           (pub.accepted_at, pub.id) < ((p #>> '{after,accepted_at}')::timestamptz, p #>> '{after,id}'))
       order by pub.accepted_at desc, pub.id desc
       limit 256
    ), page as (
      select r.id, r.accepted_at
        from recent r
       where not sciscape_private.is_campaign_categories(r.categories)
         and (not v_papers_only or (
           not sciscape_private.is_workflow_categories(r.categories)
           and not coalesce(r.categories, '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
           and not sciscape_private.is_landscape_submission_categories(r.categories)
           and not sciscape_private.is_campaign_update_categories(r.categories)
         ))
         and exists (select 1 from sciscape_private.visible_catalog v where v.id = r.id)
         and (
           exists (select 1 from sciscape_private.citation_edges e
                    where e.source_id = r.id and e.target_id = any(v_charter_ids))
           or (sciscape_private.category_match_keys(r.categories) && v_subject_keys and exists (
             select 1 from sciscape_private.campaign_subject_matches(r.categories) sm where sm.field_slug = v_scope
           ))
         )
       order by r.accepted_at desc, r.id desc
       limit 21
    )
    select array_agg(id order by accepted_at desc, id desc) into v_newest_ids from page;

    -- The prefix is safe only when it fills the page, including the lookahead.
    if cardinality(v_newest_ids) < 21 then
      v_newest_ids := null;
    end if;
  end if;

  with args as (
    select nullif(left(p ->> 'q', 300), '') as q,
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
           coalesce(p ->> 'account', 'domain:' || (p ->> 'domain')) as account,
           lower(left(p ->> 'publisher', 80)) as publisher,
           array(select jsonb_array_elements_text(coalesce(p -> 'tags', '[]'))) as tags,
           (p #>> '{after,accepted_at}')::timestamptz as after_date,
           p #>> '{after,id}' as after_id,
           coalesce((p #>> '{after,count}')::bigint, 0) as after_count,
           not exists (
             select 1 from sciscape_private.citation_edges e
              where e.source_accepted_at > coalesce((p ->> 'asOf')::timestamptz, now())
           ) as citations_live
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
  ), campaign_hits as materialized (
    select e.source_id as id,
           array_agg(e.target_id order by e.target_id) as cited_ids
      from sciscape_private.citation_edges e
     where e.target_id = any(v_charter_ids)
       and (v_newest_ids is null or e.source_id = any(v_newest_ids))
       and not e.source_is_campaign
     group by e.source_id
  ), subject_candidates as materialized (
    -- The GIN index narrows the candidates. Resolve specificity once for
    -- each distinct category array, then join the results back to the papers.
    select pub.id, pub.metadata -> 'categories' as categories
      from sciscape_private.publications pub
     where cardinality(v_subject_keys) > 0
       and (v_newest_ids is null or pub.id = any(v_newest_ids))
       and pub.accepted_at is not null
       and not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
       and sciscape_private.category_match_keys(pub.metadata -> 'categories') && v_subject_keys
  ), subject_categories as materialized (
    select distinct categories from subject_candidates
  ), matched_categories as materialized (
    select c.categories
      from subject_categories c
     where exists (
       select 1 from sciscape_private.campaign_subject_matches(c.categories) sm
        where sm.field_slug = v_scope
     )
  ), subject_hits as (
    select c.id
      from subject_candidates c
      join matched_categories m using (categories)
  ), scoped_membership as materialized (
    select coalesce(ch.id, sh.id) as id,
           coalesce(ch.cited_ids, '{}'::text[]) as cited_ids,
           (sh.id is not null) as subject_matched
      from campaign_hits ch
      full outer join subject_hits sh on sh.id = ch.id
  ), eligible as not materialized (
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata,
           sm.cited_ids, sm.subject_matched
      from scoped_membership sm
      join sciscape_private.publications pub on pub.id = sm.id
      join sciscape_private.visible_catalog visible on visible.id = pub.id
      cross join query a
     where not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
       and (not v_papers_only or (
         not sciscape_private.is_workflow_categories(pub.metadata -> 'categories')
         and not coalesce(pub.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
         and not sciscape_private.is_landscape_submission_categories(pub.metadata -> 'categories')
         and not sciscape_private.is_campaign_update_categories(pub.metadata -> 'categories')
       ))
       and pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
       and (a.prefix is null or starts_with(pub.id, a.prefix))
       and (a.key_x is null or pub.key_x = a.key_x)
       and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
         @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
       and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
       and (a.account is null or pub.key_x in (select key_x from current_account_keys) or exists (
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
    select e.id, e.accepted_at, e.cited_ids, e.subject_matched,
      case when a.sort = 'relevance' then
        round(1000000000::numeric * (
          ts_rank(e.search_text, a.exact_query, 32)::numeric +
          ts_rank(coalesce((select v.stemmed_text from sciscape_private.catalog_search_vectors v
                              where v.publication_id = e.id),
                           sciscape_private.catalog_stemmed_text(e.metadata)), a.stemmed_query, 32)::numeric
        ))::bigint
      else 0::bigint end as relevance
    from eligible e cross join query a
    where a.q is not null and (e.search_text @@ a.exact_query
       or sciscape_private.catalog_stemmed_text(e.metadata) @@ a.stemmed_query)
  ), candidates as (
    select m.* from matches m cross join query a where a.q is not null
    union all
    select e.id, e.accepted_at, e.cited_ids, e.subject_matched, 0::bigint from eligible e cross join query a
    where a.q is null
  ), ranked as (
    select m.*, case a.sort
      when 'relevance' then m.relevance
      when 'rated' then coalesce(v.vote_score, 0)
      when 'cited' then case when a.citations_live then coalesce(cc.citing_publications, 0) else coalesce(c.n, 0) end
      else 0::bigint
    end as sort_value
    from candidates m cross join query a
    left join sciscape_private.vote_counts v on a.sort = 'rated' and v.publication_id = m.id
    left join sciscape_private.citation_counts_cache cc on a.sort = 'cited' and a.citations_live and cc.target_id = m.id
    left join lateral (
      select count(*) as n from sciscape_private.citation_edges e
      where a.sort = 'cited'
        and not a.citations_live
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
      'sort_value', page.sort_value,
      'match_reasons', jsonb_build_object(
        'subjects', case when page.subject_matched then coalesce((
          select jsonb_agg(jsonb_build_object('scheme', sm.scheme, 'code', sm.code) order by sm.scheme, sm.code)
            from sciscape_private.campaign_subject_matches(d.categories) sm
           where sm.field_slug = v_scope
        ), '[]'::jsonb) else '[]'::jsonb end,
        'campaigns', case when cardinality(page.cited_ids) > 0 then coalesce((
          select jsonb_agg(jsonb_build_object(
                   'cited_id', cid,
                   'canonical_id', coalesce(cc.canonical_id, cid),
                   'title', cp.metadata ->> 'title'
                 ) order by cid)
            from unnest(page.cited_ids) as cid
            join sciscape_private.publications cp on cp.id = cid
            left join sciscape_private.campaign_canonical cc on cc.id = cid
        ), '[]'::jsonb) else '[]'::jsonb end
      ))
    order by page.sort_value desc, page.accepted_at desc, page.id desc), '[]'::jsonb)
    into v_result
  from page
  cross join lateral (
    select * from sciscape_catalog_v1.publications d where d.id = page.id offset 0
  ) d;

  return v_result;
end
$$;

create or replace function sciscape_worker_v1.campaign_info(
  p_id text,
  p_limit integer default 20,
  p_before_at timestamptz default null,
  p_before_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row sciscape_private.campaign_canonical%rowtype;
  v_canon_title text;
  v_canon_key_x text;
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
  v_equivalents jsonb;
  v_superseded_by jsonb;
  v_supersedes jsonb;
  v_fields jsonb;
  v_parents jsonb;
  v_children jsonb;
  v_has_more boolean := false;
  v_equiv_record jsonb;
  v_citing_papers bigint;
  v_update_count bigint := 0;
  v_updates jsonb := '[]'::jsonb;
  v_latest_update jsonb := null;
begin
  if p_id is null or p_id !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  select * into v_row from sciscape_private.campaign_canonical cc where cc.id = p_id;
  if not found then
    return null;
  end if;

  select p.metadata ->> 'title', p.key_x into v_canon_title, v_canon_key_x
    from sciscape_private.publications p
   where p.id = v_row.canonical_id;

  if not v_row.is_canonical then
    select jsonb_build_object(
             'canonical_id', eq.canonical_id,
             'canonical_title', v_canon_title,
             'reason', eq.reason,
             'editor', eq.editor,
             'created_at', eq.created_at
           )
      into v_equiv_record
      from sciscape_private.campaign_equivalents eq
     where eq.alias_id = p_id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', eq.alias_id,
           'title', p.metadata ->> 'title',
           'reason', eq.reason,
           'editor', eq.editor,
           'created_at', eq.created_at
         ) order by eq.alias_id), '[]'::jsonb)
    into v_equivalents
    from sciscape_private.campaign_equivalents eq
    join sciscape_private.publications p on p.id = eq.alias_id
   where eq.canonical_id = v_row.canonical_id;

  select jsonb_build_object(
           'id', s.replacement_id,
           'title', p.metadata ->> 'title',
           'reason', s.reason,
           'editor', s.editor,
           'created_at', s.created_at
         )
    into v_superseded_by
    from sciscape_private.campaign_supersessions s
    join sciscape_private.publications p on p.id = s.replacement_id
   where s.older_id = p_id
   limit 1;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.older_id,
           'title', p.metadata ->> 'title',
           'reason', s.reason,
           'editor', s.editor,
           'created_at', s.created_at
         ) order by s.older_id), '[]'::jsonb)
    into v_supersedes
    from sciscape_private.campaign_supersessions s
    join sciscape_private.publications p on p.id = s.older_id
   where s.replacement_id = v_row.canonical_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'slug', f.slug,
           'name', f.name,
           'source', ecf.source,
           'search_approved', ecf.search_approved
         ) order by f.display_order, f.slug), '[]'::jsonb)
    into v_fields
    from sciscape_private.effective_campaign_fields ecf
    join sciscape_private.campaign_fields f on f.slug = ecf.field_slug
   where ecf.campaign_id = v_row.canonical_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', ecp.parent_id,
           'title', p.metadata ->> 'title',
           'source', ecp.source
         ) order by ecp.parent_id), '[]'::jsonb)
    into v_parents
    from sciscape_private.effective_campaign_parents ecp
    join sciscape_private.publications p on p.id = ecp.parent_id
   where ecp.child_id = v_row.canonical_id;

  with child_rows as (
    select p.id, p.title, p.abstract, p.citing_papers, p.campaign_activity_at, p.accepted_at, ecp.source
      from sciscape_private.effective_campaign_parents ecp
      join sciscape_catalog_v1.publications p on p.id = ecp.child_id
     where ecp.parent_id = v_row.canonical_id
       and not p.revoked
       and (p_before_at is null or (p.campaign_activity_at, p.id) < (p_before_at, p_before_id))
     order by p.campaign_activity_at desc, p.id desc
     limit v_limit + 1
  ),
  trimmed as (
    select * from child_rows
     order by campaign_activity_at desc, id desc
     limit v_limit
  )
  select coalesce((select jsonb_agg(jsonb_build_object(
           'id', t.id,
           'title', t.title,
           'abstract', t.abstract,
           'citing_papers', t.citing_papers,
           'campaign_activity_at', t.campaign_activity_at,
           'accepted_at', t.accepted_at,
           'source', t.source
         ) order by t.campaign_activity_at desc, t.id desc) from trimmed t), '[]'::jsonb),
         (select count(*) > v_limit from child_rows)
    into v_children, v_has_more;

  -- Distinct public papers citing the canonical digest or any of its equivalents.
  select count(distinct e.source_id)
    into v_citing_papers
    from sciscape_private.citation_edges e
   where e.source_is_paper
     and e.target_id in (
           select (v_row.canonical_id collate "C")
           union
           select eq.alias_id from sciscape_private.campaign_equivalents eq
            where eq.canonical_id = v_row.canonical_id
         );

  -- Signed campaign updates from the canonical campaign's own signing key.
  with target_ids as (
    select (v_row.canonical_id collate "C") as id
    union
    select eq.alias_id from sciscape_private.campaign_equivalents eq
     where eq.canonical_id = v_row.canonical_id
  ),
  matched_updates as (
    select distinct p.id, p.title, p.abstract, p.accepted_at, p.proven_at, p.descriptors
      from sciscape_private.citation_edges e
      join target_ids t on t.id = e.target_id
      join sciscape_private.publications raw_pub on raw_pub.id = e.source_id
      join sciscape_catalog_v1.publications p on p.id = e.source_id
     where e.source_is_campaign_update
       and not e.source_is_campaign
       and raw_pub.key_x = v_canon_key_x
       and not p.revoked
  ),
  ordered_updates as (
    select * from matched_updates
     order by accepted_at desc, id desc
  )
  select count(*)::bigint,
         coalesce((select jsonb_agg(jsonb_build_object(
           'id', u.id,
           'title', u.title,
           'abstract', u.abstract,
           'accepted_at', u.accepted_at,
           'proven_at', u.proven_at
         ) order by u.accepted_at desc, u.id desc) from (select * from ordered_updates limit 20) u), '[]'::jsonb),
         (select jsonb_build_object(
           'id', u.id,
           'title', u.title,
           'abstract', u.abstract,
           'accepted_at', u.accepted_at,
           'proven_at', u.proven_at,
           'descriptors', u.descriptors
         ) from ordered_updates u limit 1)
    into v_update_count, v_updates, v_latest_update
    from ordered_updates;

  return jsonb_build_object(
    'id', v_row.id,
    'title', v_row.metadata ->> 'title',
    'abstract', v_row.metadata ->> 'abstract',
    'canonical_id', v_row.canonical_id,
    'canonical_title', v_canon_title,
    'is_canonical', v_row.is_canonical,
    'same_question_as', v_equiv_record,
    'equivalents', v_equivalents,
    'superseded_by', v_superseded_by,
    'supersedes', v_supersedes,
    'fields', v_fields,
    'parents', v_parents,
    'children', v_children,
    'has_more_children', v_has_more,
    'canonical_citing_papers', v_citing_papers,
    'latest_update', v_latest_update,
    'updates', v_updates,
    'update_count', v_update_count
  );
end
$$;

create or replace function sciscape_private.compute_campaign_field_activity(p_as_of timestamptz)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with recursive recent_papers as materialized (
    select p.id, p.metadata -> 'categories' as categories
    from sciscape_private.publications p
    join sciscape_private.visible_catalog v on v.id = p.id
    where p.accepted_at between p_as_of - interval '24 hours' and p_as_of
      and not sciscape_private.is_campaign_categories(p.metadata -> 'categories')
      and not sciscape_private.is_workflow_categories(p.metadata -> 'categories')
      and not coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
      and not sciscape_private.is_landscape_submission_categories(p.metadata -> 'categories')
      and not sciscape_private.is_campaign_update_categories(p.metadata -> 'categories')
  ),
  placements as materialized (
    select campaign_id, field_slug from sciscape_private.effective_campaign_fields
  ),
  parents as materialized (
    select child_id, parent_id from sciscape_private.effective_campaign_parents
  ),
  equivalents as materialized (
    select alias_id, canonical_id from sciscape_private.campaign_equivalents
  ),
  placed_campaigns as (
    select distinct campaign_id from placements
  ),
  cited_targets as materialized (
    select p.campaign_id as id, p.campaign_id from placed_campaigns p
     where not exists (select 1 from equivalents e where e.alias_id = p.campaign_id)
    union all
    select e.alias_id, p.campaign_id from placed_campaigns p
     join equivalents e on e.canonical_id = p.campaign_id
  ),
  cited_campaigns as (
    select e.source_id as paper_id, e.source_accepted_at as accepted_at, c.campaign_id
    from cited_targets c
    cross join lateral (
      select e.source_id, e.source_accepted_at from sciscape_private.citation_edges e
       where e.target_id = c.id and e.source_is_paper
         and e.source_accepted_at between p_as_of - interval '24 hours' and p_as_of
      offset 0
    ) e
    join recent_papers p on p.id = e.source_id
  ),
  ancestors(field_slug, campaign_id, paper_id, accepted_at) as (
    select f.field_slug, f.campaign_id, c.paper_id, c.accepted_at
    from cited_campaigns c join placements f on f.campaign_id = c.campaign_id
    union
    select a.field_slug, e.parent_id, a.paper_id, a.accepted_at
    from ancestors a
    join parents e on e.child_id = a.campaign_id
    join placements f on f.campaign_id = e.parent_id and f.field_slug = a.field_slug
  ),
  root_papers as materialized (
    select a.* from ancestors a
    where not exists (
      select 1 from parents e
      join placements f on f.campaign_id = e.parent_id and f.field_slug = a.field_slug
      where e.child_id = a.campaign_id
    )
  ),
  subject_categories as materialized (
    select distinct categories from recent_papers
  ),
  matched_categories as materialized (
    select distinct c.categories, m.field_slug
    from subject_categories c
    cross join lateral sciscape_private.campaign_subject_matches(c.categories) m
  ),
  field_papers as (
    select f.field_slug, c.paper_id
    from cited_campaigns c join placements f on f.campaign_id = c.campaign_id
    union
    select m.field_slug, p.id
    from matched_categories m join recent_papers p using (categories)
  ),
  field_totals as (
    select field_slug, count(*) as papers
    from field_papers group by field_slug
  ),
  campaign_totals as (
    select field_slug, campaign_id, count(*) as papers, max(accepted_at) as latest_paper
    from root_papers group by field_slug, campaign_id
  ),
  leaders as (
    select distinct on (field_slug) field_slug, campaign_id
    from campaign_totals order by field_slug, papers desc, latest_paper desc, campaign_id
  ),
  distinct_leaders as (
    -- Link each campaign once, under its highest-ranked field.
    select distinct on (l.campaign_id) l.field_slug, l.campaign_id
    from leaders l
    join field_totals t on t.field_slug = l.field_slug
    join sciscape_private.campaign_fields f on f.slug = l.field_slug
    order by l.campaign_id, t.papers desc, f.display_order, f.slug
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'slug', f.slug, 'name', f.name, 'papers', t.papers,
      'campaign_id', l.campaign_id, 'campaign_title', p.metadata ->> 'title'
    ) order by t.papers desc, f.display_order, f.slug), '[]'::jsonb)
  from field_totals t
  join sciscape_private.campaign_fields f on f.slug = t.field_slug
  left join distinct_leaders l on l.field_slug = f.slug
  left join sciscape_private.publications p on p.id = l.campaign_id
$$;

create or replace function sciscape_private.search_index_batch(p_after text, p_edge boolean)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with candidates as materialized (
    (select q.publication_id as id, q.revision
       from sciscape_private.search_index_pending q
      where p_after is null
      order by q.publication_id limit (case when p_edge then 75 else 150 end))
    union all
    (select p.id, null::bigint
       from sciscape_private.publications p
      where p_after is not null and p.id > p_after and p.accepted_at is not null
      order by p.id limit (case when p_edge then 75 else 150 end))
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'revision', c.revision::text, 'document', d.doc)
                             order by c.id), '[]'::jsonb)
    from candidates c
    left join lateral (
      select jsonb_build_object(
        'key_x', p.key_x, 'accepted_at', to_char(p.accepted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'tags', to_jsonb(sciscape_private.keyword_tags(p.metadata -> 'keywords')),
        'papers_only', not (
          sciscape_private.is_campaign_categories(p.metadata -> 'categories')
          or sciscape_private.is_workflow_categories(p.metadata -> 'categories')
          or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
          or sciscape_private.is_landscape_submission_categories(p.metadata -> 'categories')
          or sciscape_private.is_campaign_update_categories(p.metadata -> 'categories')
        )
      ) || case when p_edge then jsonb_build_object(
        'card', card.card,
        'cited', card.cited, 'rated', card.rated,
        'is_campaign', sciscape_private.is_campaign_categories(p.metadata -> 'categories'),
        'targets', coalesce((
          select jsonb_agg(e.target_id order by e.target_id)
          from sciscape_private.citation_edges e
          join sciscape_private.publications target on target.id = e.target_id
          where e.source_id = p.id and not e.source_is_campaign
            and sciscape_private.is_campaign_categories(target.metadata -> 'categories')
        ), '[]'::jsonb),
        'subjects', coalesce((
          select jsonb_agg(jsonb_build_object('field', m.field_slug, 'scheme', m.scheme, 'code', m.code)
                           order by m.field_slug, m.scheme, m.code)
          from sciscape_private.campaign_subject_matches(p.metadata -> 'categories') m
        ), '[]'::jsonb)
      ) else jsonb_build_object(
        'title', p.metadata ->> 'title', 'abstract', p.metadata ->> 'abstract',
        'keywords', coalesce(p.metadata -> 'keywords', '[]'::jsonb),
        'categories', coalesce(p.metadata -> 'categories', '[]'::jsonb),
        'domains', coalesce((
          select jsonb_agg(distinct account.account_id order by account.account_id)
            from sciscape_private.admission_claims a join sciscape_private.account_claims account on account.id = a.claim_id
           where a.publication_id = p.id and account.account_type = 'domain'
        ), '[]'::jsonb)
      ) end as doc
      from sciscape_private.publications p
      join sciscape_private.visible_catalog v on v.id = p.id
      left join lateral (
        select jsonb_build_object(
          'id', d.id, 'public_key', d.public_key, 'title', d.title, 'abstract', d.abstract,
          'categories', d.categories, 'keywords', d.keywords, 'display', d.display, 'accepted_at', d.accepted_at,
          'proven_at', d.proven_at, 'admission_accounts', d.admission_accounts, 'current_accounts', d.current_accounts,
          'publisher_names', d.publisher_names, 'revoked', d.revoked, 'descriptors', d.descriptors,
          'citing_publications', d.citing_publications, 'upvotes', d.upvotes, 'downvotes', d.downvotes
        ) as card, d.citing_publications as cited, d.vote_score as rated
        from sciscape_catalog_v1.publications d where p_edge and d.id = p.id offset 0
      ) card on true
      where p.id = c.id
      offset 0
    ) d on true
$$;

revoke all on function sciscape_private.is_campaign_update_categories(jsonb) from public, anon, authenticated, service_role;

select sciscape_private.refresh_citation_edges(null);
select sciscape_private.refresh_citation_counts(null);
