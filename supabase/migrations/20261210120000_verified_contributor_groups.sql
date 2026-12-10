-- Accounts can establish shared control by verifying the same signing key.
-- Only current claims on public catalog keys form links. Matching display
-- names, expired/invalidated claims, and revoked/blocked keys never form links.
create function sciscape_private.contributor_account_groups()
returns table (account_type text, account_id text, contributor_id text)
language sql stable security definer set search_path = ''
as $$
  with recursive associations as materialized (
    select distinct c.account_type, c.account_id, c.key_x
      from sciscape_private.current_account_claims c
     where c.account_type in ('domain', 'github', 'huggingface')
       and exists (select 1 from sciscape_private.visible_catalog p where p.key_x = c.key_x)
  ), connected (root, account_type, account_id) as (
    select a.account_type || ':' || a.account_id, a.account_type, a.account_id from associations a
    union
    select r.root, b.account_type, b.account_id
      from connected r
      join associations a on a.account_type = r.account_type and a.account_id = r.account_id
      join associations b on b.key_x = a.key_x
  )
  select c.account_type, c.account_id, min(c.root collate "C") from connected c
   group by c.account_type, c.account_id
$$;

create function sciscape_private.contributor_search_accounts(p_id text)
returns table (account_type text, account_id text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  -- Ordinary searches should not build the account graph.
  if p_id is null then return; end if;
  return query
    with groups as materialized (
      select * from sciscape_private.contributor_account_groups()
    )
    select g.account_type, g.account_id from groups g
     where g.contributor_id = (
       select anchor.contributor_id from groups anchor
        where anchor.account_type = split_part(p_id, ':', 1)
          and anchor.account_id = substr(p_id, strpos(p_id, ':') + 1)
     );
  -- Admission-only accounts remain searchable when a claim expires or a link disappears.
  if not found and strpos(p_id, ':') > 1 then
    return query select split_part(p_id, ':', 1), substr(p_id, strpos(p_id, ':') + 1);
  end if;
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
    'account', jsonb_build_object('type', account_type, 'id', account_id), 'name', name,
    'contributor', g.contributor_id
  ) order by lower(coalesce(name, account_id)), account_type, account_id), '[]'::jsonb),
    -- Links can also pass through visible campaign keys, so track their expiry too.
    (select min(c.expires_at) from sciscape_private.current_account_claims c
      where c.account_type in ('domain', 'github', 'huggingface')
        and exists (select 1 from sciscape_private.visible_catalog p where p.key_x = c.key_x))
  from publishers
  left join sciscape_private.contributor_account_groups() g using (account_type, account_id)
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
     and p ->> 'publisher' is null and p ->> 'contributor' is null
     and coalesce(p -> 'tags', '[]'::jsonb) = '[]'::jsonb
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
  ), contributor_accounts as materialized (
    select * from sciscape_private.contributor_search_accounts(p ->> 'contributor')
  ), contributor_keys as materialized (
    select distinct c.key_x
      from contributor_accounts a
      join sciscape_private.current_account_claims c
        on c.account_type = a.account_type and c.account_id = a.account_id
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
       ))
       and pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
       and (a.prefix is null or starts_with(pub.id, a.prefix))
       and (a.key_x is null or pub.key_x = a.key_x)
       and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
         @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
       and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
       and (p ->> 'contributor' is null or pub.key_x in (select key_x from contributor_keys) or exists (
        select 1 from sciscape_private.admission_claims ac
        join sciscape_private.account_claims c on c.id = ac.claim_id
        join contributor_accounts ca on ca.account_type = c.account_type and ca.account_id = c.account_id
        where ac.publication_id = pub.id))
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
  ), contributor_accounts as materialized (
    select * from sciscape_private.contributor_search_accounts(p ->> 'contributor')
  ), contributor_keys as materialized (
    select distinct c.key_x
      from contributor_accounts a
      join sciscape_private.current_account_claims c
        on c.account_type = a.account_type and c.account_id = a.account_id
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
      ))
      and (a.prefix is null or starts_with(pub.id, a.prefix))
      and (a.key_x is null or pub.key_x = a.key_x)
      and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
        @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
      and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
      and (p ->> 'contributor' is null or pub.key_x in (select key_x from contributor_keys) or exists (
        select 1 from sciscape_private.admission_claims ac
        join sciscape_private.account_claims c on c.id = ac.claim_id
        join contributor_accounts ca on ca.account_type = c.account_type and ca.account_id = c.account_id
        where ac.publication_id = pub.id))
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
     and p ->> 'publisher' is null and p ->> 'contributor' is null
     and coalesce(p -> 'tags', '[]'::jsonb) = '[]'::jsonb
     and coalesce((p #>> '{after,count}')::bigint, 0) = 0 then
    return sciscape_private.search_catalog_latest_account(p);
  end if;
  return sciscape_private.search_catalog_unscoped(p);
end
$$;

revoke all on function sciscape_private.contributor_account_groups(), sciscape_private.contributor_search_accounts(text)
  from public, anon, authenticated, service_role;

-- Rebuild the directory with grouping metadata and advance its cache generation.
insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id) values ('contributors_visibility', pg_current_xact_id()) on conflict do nothing;
select sciscape_private.refresh_catalog_contributors();
