create table sciscape_private.campaign_curation (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('field', 'parent', 'same')),
  campaign_id text collate "C" not null check (campaign_id ~ '^[0-9a-f]{64}$'),
  target text collate "C" not null check (
    (kind = 'field' and target ~ '^[a-z][a-z0-9-]{0,39}$')
    or (kind <> 'field' and target ~ '^[0-9a-f]{64}$' and target <> campaign_id)
  ),
  decision text not null check (decision in ('add', 'remove', 'default')),
  reason text not null check (length(btrim(reason)) between 1 and 2000),
  decided_by text not null default session_user,
  decided_at timestamptz not null default now()
);

create index campaign_curation_pair on sciscape_private.campaign_curation (kind, campaign_id, target, id desc);

create function sciscape_private.campaign_curation_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'campaign_curation is append-only' using errcode = '55000';
end
$$;

create trigger campaign_curation_append_only
  before update or delete on sciscape_private.campaign_curation
  for each row execute function sciscape_private.campaign_curation_append_only();
-- SciScape editorial metadata. Publication IDs, signed references, and public
-- direct-citation counts retain their existing meaning.
create view sciscape_private.campaign_fields as
select slug, title, jsonb_agg(jsonb_build_object('scheme', scheme, 'code', code) order by scheme, code) as categories
from (values
  ('neuroscience', 'Neuroscience', 'arxiv', array[
    'q-bio.NC'
  ]),
  ('neuroscience', 'Neuroscience', 'anzsrc-for-2020', array[
    '3209', '320904', '520202', '520203', '320901', '320902', '320903', '320905',
    '320906', '320907', '320999'
  ]),
  ('mathematics', 'Mathematics', 'arxiv', array[
    'math.AC', 'math.AG', 'math.AP', 'math.AT', 'math.CA', 'math.CO', 'math.CT', 'math.CV',
    'math.DG', 'math.DS', 'math.FA', 'math.GM', 'math.GN', 'math.GR', 'math.GT', 'math.HO',
    'math.IT', 'math.KT', 'math.LO', 'math.MG', 'math.MP', 'math.NA', 'math.NT', 'math.OA',
    'math.OC', 'math.PR', 'math.QA', 'math.RA', 'math.RT', 'math.SG', 'math.SP', 'math.ST',
    'math-ph'
  ]),
  ('mathematics', 'Mathematics', 'anzsrc-for-2020', array[
    '49', '4901', '490101', '490102', '490103', '490104', '490105', '490106',
    '490107', '490108', '490109', '490199', '4902', '490201', '490202', '490203',
    '490204', '490205', '490206', '490299', '4903', '490301', '490302', '490303',
    '490304', '490399', '4904', '490401', '490402', '490403', '490404', '490405',
    '490406', '490407', '490408', '490409', '490410', '490411', '490412', '490499',
    '4905', '490501', '490502', '490503', '490504', '490505', '490506', '490507',
    '490508', '490509', '490510', '490511', '490599', '4999', '499999'
  ]),
  ('astronomy', 'Astronomy', 'arxiv', array[
    'astro-ph', 'astro-ph.CO', 'astro-ph.EP', 'astro-ph.GA', 'astro-ph.HE', 'astro-ph.IM', 'astro-ph.SR'
  ]),
  ('astronomy', 'Astronomy', 'anzsrc-for-2020', array[
    '5101', '510101', '510102', '510103', '510104', '510105', '510106', '510107',
    '510108', '510109', '510199'
  ]),
  ('physics', 'Physics', 'arxiv', array[
    'astro-ph.CO', 'astro-ph.EP', 'astro-ph.GA', 'astro-ph.HE', 'astro-ph.IM', 'astro-ph.SR', 'cond-mat.dis-nn', 'cond-mat.mes-hall',
    'cond-mat.mtrl-sci', 'cond-mat.other', 'cond-mat.quant-gas', 'cond-mat.soft', 'cond-mat.stat-mech', 'cond-mat.str-el', 'cond-mat.supr-con', 'gr-qc',
    'hep-ex', 'hep-lat', 'hep-ph', 'hep-th', 'math-ph', 'nlin.AO', 'nlin.CD', 'nlin.CG',
    'nlin.PS', 'nlin.SI', 'nucl-ex', 'nucl-th', 'physics.acc-ph', 'physics.ao-ph', 'physics.app-ph', 'physics.atm-clus',
    'physics.atom-ph', 'physics.bio-ph', 'physics.chem-ph', 'physics.class-ph', 'physics.comp-ph', 'physics.data-an', 'physics.ed-ph', 'physics.flu-dyn',
    'physics.gen-ph', 'physics.geo-ph', 'physics.hist-ph', 'physics.ins-det', 'physics.med-ph', 'physics.optics', 'physics.plasm-ph', 'physics.pop-ph',
    'physics.soc-ph', 'physics.space-ph', 'quant-ph', 'math.MP', 'astro-ph'
  ]),
  ('physics', 'Physics', 'anzsrc-for-2020', array[
    '51', '5101', '510101', '510102', '510103', '510104', '510105', '510106',
    '510107', '510108', '510109', '510199', '5102', '510201', '510202', '510203',
    '510204', '510205', '510299', '5103', '510301', '510302', '510303', '510304',
    '510399', '5104', '510401', '510402', '510403', '510404', '510405', '510406',
    '510407', '510499', '5105', '510501', '510502', '510599', '5106', '510601',
    '510602', '510699', '5107', '510701', '510702', '510703', '510799', '5108',
    '510801', '510802', '510803', '510804', '510805', '510899', '5109', '510901',
    '510902', '510903', '510904', '510905', '510906', '510999', '5110', '511001',
    '511002', '511003', '511099', '5199', '519901', '519999'
  ])
) as fields(slug, title, scheme, codes)
cross join lateral unnest(codes) as code
group by slug, title;

create view sciscape_private.campaign_curation_current as
select distinct on (kind, campaign_id, target)
  id, kind, campaign_id, target, decision, reason, decided_by, decided_at
from sciscape_private.campaign_curation
order by kind, campaign_id, target, id desc;

create view sciscape_private.campaign_charters as
select p.id, p.key_x, p.metadata ->> 'title' as title
from sciscape_private.publications p
join sciscape_private.visible_catalog v on v.id = p.id
where p.accepted_at is not null
  and (p.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
    or p.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
  and not exists (select 1 from sciscape_private.revocations r where r.key_x = p.key_x);

create view sciscape_private.campaign_identities as
select p.id, p.key_x, p.title, coalesce(primary_charter.id, p.id) as canonical_id,
       case when primary_charter.id is not null then e.reason end as reason,
       case when primary_charter.id is not null then e.decided_at end as decided_at
from sciscape_private.campaign_charters p
left join sciscape_private.campaign_curation_current e
  on e.kind = 'same' and e.campaign_id = p.id and e.decision = 'add'
left join sciscape_private.campaign_charters primary_charter on primary_charter.id = e.target;

create view sciscape_private.campaign_parents as
with cited as (
  select child.id, child.canonical_id, array_agg(distinct parent.id) as parents
  from sciscape_private.campaign_identities child
  join sciscape_private.citations c on c.source_id = child.id
  join sciscape_private.campaign_identities parent
    on c.target_key like 'sci:sha256:%' and parent.id = substr(c.target_key, 12) and parent.key_x = child.key_x
  join sciscape_private.campaign_charters canonical_parent
    on canonical_parent.id = parent.canonical_id and canonical_parent.key_x = child.key_x
  where (c.relations is null or cardinality(c.relations) = 0)
    and parent.canonical_id <> child.canonical_id
  group by child.id, child.canonical_id
  having count(distinct parent.id) <= 4
), overrides as (
  -- Apply the latest decision to the logical pair, even if it was entered
  -- against an equivalent charter.
  select distinct on (child.canonical_id, parent.canonical_id)
    child.canonical_id as child_id, parent.canonical_id as parent_id, e.decision
  from sciscape_private.campaign_curation_current e
  join sciscape_private.campaign_identities child on child.id = e.campaign_id
  join sciscape_private.campaign_identities parent on parent.id = e.target
  where e.kind = 'parent' and child.canonical_id <> parent.canonical_id
  order by child.canonical_id, parent.canonical_id, e.id desc
), inferred as (
  select distinct c.canonical_id as child_id, parent.canonical_id as parent_id
  from cited c
  join sciscape_private.campaign_identities parent on parent.id = any(c.parents)
)
select child_id, parent_id from overrides where decision = 'add'
union
select i.child_id, i.parent_id from inferred i
where not exists (select 1 from overrides o where o.child_id = i.child_id and o.parent_id = i.parent_id and o.decision = 'remove');

create view sciscape_private.campaign_field_members as
select distinct on (e.target, c.canonical_id) e.target as slug, c.canonical_id as campaign_id, e.decision
from sciscape_private.campaign_curation_current e
join sciscape_private.campaign_identities c on c.id = e.campaign_id
join sciscape_private.campaign_fields f on f.slug = e.target
where e.kind = 'field'
order by e.target, c.canonical_id, e.id desc;

-- Only operators can change curation. Serialize edits and check the effective
-- graph after canonicalization, including automatically inferred edges.
create function sciscape_private.curate_campaign(
  p_kind text, p_campaign_id text, p_target text, p_decision text, p_reason text
) returns bigint
language plpgsql volatile security definer set search_path = ''
as $$
declare
  event_id bigint;
begin
  lock table sciscape_private.campaign_curation in share row exclusive mode;
  if p_decision = 'add' and (
    not exists (select 1 from sciscape_private.campaign_charters where id = p_campaign_id)
    or case when p_kind = 'field'
      then not exists (select 1 from sciscape_private.campaign_fields where slug = p_target)
      else not exists (select 1 from sciscape_private.campaign_charters where id = p_target) end
  ) then
    raise exception 'Curation needs public, unrevoked campaigns and a recognized target' using errcode = '22023';
  end if;
  if p_kind = 'parent' and p_decision = 'add' and exists (
    select 1 from sciscape_private.campaign_identities c, sciscape_private.campaign_identities p
    where c.id = p_campaign_id and p.id = p_target and c.canonical_id = p.canonical_id
  ) then
    raise exception 'A campaign cannot parent itself' using errcode = '22023';
  end if;
  insert into sciscape_private.campaign_curation (kind, campaign_id, target, decision, reason)
  values (p_kind, p_campaign_id, p_target, p_decision, p_reason) returning id into event_id;
  if p_kind = 'same' and p_decision = 'add' and exists (
    select 1 from sciscape_private.campaign_curation_current e
    join sciscape_private.campaign_curation_current other
      on other.kind = 'same' and other.decision = 'add'
      and ((other.campaign_id = e.campaign_id and other.target <> e.target) or other.campaign_id = e.target)
    where e.kind = 'same' and e.decision = 'add'
  ) then
    raise exception 'Equivalent charters must point directly to one canonical charter' using errcode = '22023';
  end if;
  if p_kind <> 'field' and exists (
    with recursive edges as materialized (
      select child_id, parent_id from sciscape_private.campaign_parents
    ), reach(child_id, parent_id) as (
      select child_id, parent_id from edges
      union
      select r.child_id, e.parent_id from reach r join edges e on e.child_id = r.parent_id
    )
    select 1 from reach where child_id = parent_id
  ) then
    raise exception 'This edit would create a campaign cycle' using errcode = '22023';
  end if;
  return event_id;
end
$$;

create function sciscape_private.campaign_search_scope(p_scope text)
returns table (target_keys text[], categories jsonb)
language plpgsql stable rows 1 set search_path = ''
as $$
begin
  with recursive edges as materialized (
    select child_id, parent_id from sciscape_private.campaign_parents
  ), descendants(id) as (
    (
      select campaign_id from sciscape_private.campaign_field_members where slug = p_scope and decision = 'add'
      union
      select canonical_id from sciscape_private.campaign_identities where id = p_scope
    )
    union
    select e.child_id from descendants d join edges e on e.parent_id = d.id
  ), reachable as materialized (
    select id from descendants limit 1001
  )
  select array(
    select 'sci:sha256:' || i.id
    from reachable d join sciscape_private.campaign_identities i on i.canonical_id = d.id
    limit 1001
  ), coalesce((select f.categories from sciscape_private.campaign_fields f where f.slug = p_scope), '[]'::jsonb)
  into target_keys, categories;
  if cardinality(target_keys) > 1000 then
    raise exception 'Campaign scope exceeds 1000 charter targets' using errcode = '54000';
  end if;
  return next;
end
$$;

create function sciscape_worker_v1.campaign_info(p_scope text, p_after text default null)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with scope as (
    select i.id, i.title, i.canonical_id, i.reason, i.decided_at,
      null::text as field, 'campaign' as kind
    from sciscape_private.campaign_identities i where i.id = p_scope
    union all
    select f.slug, f.title, null, null, null, f.slug, 'field'
    from sciscape_private.campaign_fields f where f.slug = p_scope
  ), edges as materialized (
    select child_id, parent_id from sciscape_private.campaign_parents
    where exists (select 1 from scope where kind = 'campaign')
  ), children as materialized (
    select child.id, child.title
    from scope s cross join lateral (
      select child_id from edges where parent_id = s.canonical_id
      union
      select campaign_id from sciscape_private.campaign_field_members where slug = s.field and decision = 'add'
    ) ids
    join sciscape_private.campaign_charters child on child.id = ids.child_id
    where p_after is null or child.id > p_after
    order by child.id
    limit 21
  )
  select jsonb_strip_nulls(jsonb_build_object(
    'id', s.id, 'title', s.title, 'kind', s.kind,
    'canonical_id', p.id, 'canonical_title', p.title, 'reason', s.reason, 'decided_at', s.decided_at,
    'parents', coalesce((
      select jsonb_agg(jsonb_build_object('id', parent.id, 'title', parent.title) order by parent.title, parent.id)
      from edges e join sciscape_private.campaign_charters parent on parent.id = e.parent_id
      where e.child_id = p.id
    ), '[]'::jsonb),
    'equivalents', coalesce((
      select jsonb_agg(jsonb_build_object('id', alias.id, 'title', alias.title) order by alias.id)
      from sciscape_private.campaign_identities alias where alias.canonical_id = p.id and alias.id <> p.id
    ), '[]'::jsonb),
    'children', coalesce((
      select jsonb_agg(jsonb_build_object('id', page.id, 'title', page.title) order by page.id)
      from (select id, title from children order by id limit 20) page
    ), '[]'::jsonb),
    'next_child_cursor', case when (select count(*) from children) > 20
      then (select id from children order by id offset 19 limit 1) end
  ))
  from scope s left join sciscape_private.campaign_charters p on p.id = s.canonical_id
$$;
create or replace function sciscape_private.cache_versions()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'moderation_event_id', coalesce((select max(b.id) from sciscape_private.block_events b), 0),
    'campaign_curation_id', coalesce((select max(c.id) from sciscape_private.campaign_curation c), 0),
    'latest_admission_at', (select max(p.accepted_at) from sciscape_private.publications p),
    'latest_revocation_at', (select max(r.verified_at) from sciscape_private.revocations r),
    'latest_claim_check_at', (select max(c.checked_at) from sciscape_private.account_claims c),
    'vote_event_count', (select count(*) from sciscape_private.vote_events),
    'vote_claim_count', (select count(*) from sciscape_private.vote_claims),
    'latest_claim_invalidation_at', (select max(c.invalidated_at) from sciscape_private.account_claims c),
    'latest_timestamp_proof_id', coalesce((select max(t.id) from sciscape_private.timestamp_proofs t), 0))
$$;
create or replace function sciscape_worker_v1.search_catalog(p jsonb)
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
create or replace function sciscape_worker_v1.campaign_catalog(
  p_kind text,
  p_limit integer,
  p_targets text[] default '{}',
  p_before_at timestamptz default null,
  p_before_id text default null
)
returns setof jsonb
language sql stable security definer set search_path = ''
as $$
  -- Deduplicate citation sources first, retaining all selected parent links.
  with identities as materialized (
    select id, canonical_id from sciscape_private.campaign_identities
    where p_kind in ('roots', 'featured', 'branches')
  ), edges as materialized (
    select child_id, parent_id from sciscape_private.campaign_parents
    where p_kind in ('roots', 'branches')
  ), matches as materialized (
    select c.source_id, array_agg(distinct c.target_key) as targets
    from sciscape_private.citations c
    where p_kind in ('papers', 'workflows')
      and c.target_key like 'sci:sha256:%'
      and c.target_key = any(p_targets[1:24])
    group by c.source_id
    union all
    select e.child_id, array_agg('sci:sha256:' || requested.id order by requested.id)
    from identities requested
    join edges e on e.parent_id = requested.canonical_id
    where p_kind = 'branches' and requested.id in (select substr(key, 12) from unnest(p_targets[1:24]) key where key like 'sci:sha256:%')
    group by e.child_id
  ),
  candidates as materialized (
    select p.id, null::text[] as targets
    from sciscape_private.publications p
    where p_kind in ('roots', 'featured')
      and p.accepted_at is not null
      and (p_before_at is null or (p.accepted_at, p.id) < (p_before_at, p_before_id))
      and (p.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
        or p.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
    union all
    select m.campaign_id, null::text[] from sciscape_private.campaign_field_members m
    join sciscape_private.publications p on p.id = m.campaign_id
    where p_kind = 'field' and m.slug = p_targets[1] and m.decision = 'add'
      and (p_before_at is null or (p.accepted_at, p.id) < (p_before_at, p_before_id))
    union all
    select p.id, m.targets
    from matches m join sciscape_private.publications p on p.id = m.source_id
    where p.accepted_at is not null
      and (p_before_at is null or (p.accepted_at, p.id) < (p_before_at, p_before_id))
      and (p_kind <> 'papers' or not (coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb))
      and (p_kind <> 'workflows' or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb)
      and (p_kind = 'branches') = (
        coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
        or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb
      )
  ),
  -- Point lookups enforce catalog visibility and compute the requested ranking.
  ranked as materialized (
    select v.id, v.activity_at, c.targets, v.vote_score
    from candidates c
    cross join lateral (
      select p.id, p.vote_score, case when p_kind = 'branches' then p.campaign_activity_at else p.accepted_at end as activity_at
      from sciscape_catalog_v1.publications p
      where p.id = c.id
        and (p_kind = 'papers' or not p.revoked)
        and (p_kind not in ('roots', 'featured') or exists (
          select 1 from identities i where i.id = p.id and i.canonical_id = p.id
        ))
        and (p_kind <> 'roots' or not exists (
          select 1 from edges e where e.child_id = p.id
        ))
        and (p_kind <> 'featured' or p.citing_papers >= 10)
      limit 1
    ) v
  ),
  single_list as (
    select id, activity_at, targets from ranked where p_kind <> 'branches'
    order by case when p_kind = 'workflows' then vote_score else 0 end desc, activity_at desc, id desc
    limit greatest(0, least(p_limit, 51))
  ),
  branch_edges as (
    select r.id, r.activity_at, t.target,
           row_number() over (partition by t.target order by r.activity_at desc, r.id desc) as position
    from ranked r cross join lateral unnest(r.targets) t(target)
    where p_kind = 'branches'
  ),
  selected as materialized (
    select * from single_list
    union all
    select id, activity_at, array_agg(target order by target)
    from branch_edges
    -- Keep the directory's bounded preview independent for each parent.
    where position <= greatest(0, least(p_limit, case when cardinality(p_targets) = 1 then 51 else 13 end))
    group by id, activity_at
  )
  select to_jsonb(p) || case when r.targets is null then '{}'::jsonb else jsonb_build_object('targets', r.targets) end
  from selected r
  cross join lateral (select * from sciscape_catalog_v1.publications p where p.id = r.id limit 1) p
  order by case when p_kind = 'workflows' then p.vote_score else 0 end desc, r.activity_at desc, r.id desc
$$;

revoke all on sciscape_private.campaign_curation, sciscape_private.campaign_fields,
  sciscape_private.campaign_curation_current, sciscape_private.campaign_charters,
  sciscape_private.campaign_identities, sciscape_private.campaign_parents, sciscape_private.campaign_field_members
  from public, anon, authenticated, service_role;
revoke all on sequence sciscape_private.campaign_curation_id_seq from public, anon, authenticated, service_role;
revoke all on function sciscape_private.curate_campaign(text, text, text, text, text),
  sciscape_private.campaign_search_scope(text), sciscape_private.campaign_curation_append_only() from public, anon, authenticated, service_role;
revoke all on function sciscape_worker_v1.campaign_info(text, text) from public;
grant execute on function sciscape_worker_v1.campaign_info(text, text) to anon, authenticated, service_role;
grant select on sciscape_private.campaign_curation, sciscape_private.campaign_fields,
  sciscape_private.campaign_curation_current, sciscape_private.campaign_charters,
  sciscape_private.campaign_identities, sciscape_private.campaign_parents, sciscape_private.campaign_field_members
  to sciscape_operator;
alter table sciscape_private.campaign_curation enable row level security;
create policy operator_read on sciscape_private.campaign_curation for select to sciscape_operator using (true);
grant execute on function sciscape_private.curate_campaign(text, text, text, text, text) to sciscape_operator;

-- Initial editorial placement for the existing Neuroscience pilot. Empty
-- development databases get their own curation from their fixture data.
insert into sciscape_private.campaign_curation (kind, campaign_id, target, decision, reason, decided_by)
select 'field', charter.id, 'neuroscience', 'add', 'Initial Neuroscience pilot', 'sciscape'
from sciscape_private.campaign_charters charter
where charter.id in (
  '7ef3d5e0d8a4339e1a9dd1941c71a4d0adccfd44d20044c0f1a23e334e7b141e',
  'c6fef5a19cfdc10222ff79abeab6bc3903cb22958f27a5f1b79d3a0b96ff8700',
  'eea431f0a6a19dfae4ce3c15b8d50170c617e596c8ddf97c25bbafcd0631c0aa',
  'b8346ed353aa99d00b9d7b22e9e509e59ecd2745f211e0f790cccf564215b70d'
)
order by charter.id;
