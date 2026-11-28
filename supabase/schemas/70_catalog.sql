-- Catalog: public read-only views (sciscape_catalog_v1), read-side lookup
-- functions, and the Worker lookup API (sciscape_worker_v1).
--
-- Views run with their owner's privileges and read private tables only through
-- the visibility views in 50_moderation.sql. They call no non-builtin
-- functions, so the anon role needs only SELECT on the views themselves.

create view sciscape_catalog_v1.publications with (security_barrier = true) as
select p.id,
       k.public_key,
       p.metadata ->> 'title' as title,
       p.metadata ->> 'abstract' as abstract,
       coalesce(p.metadata -> 'categories', '[]'::jsonb) as categories,
       coalesce(p.metadata -> 'keywords', '[]'::jsonb) as keywords,
       coalesce(p.metadata -> 'display', '[]'::jsonb) as display,
       p.accepted_at,
       coalesce((select jsonb_agg(distinct jsonb_build_object('type', c.account_type, 'id', c.account_id))
                   from sciscape_private.admission_claims ac
                   join sciscape_private.account_claims c on c.id = ac.claim_id
                  where ac.publication_id = p.id), '[]'::jsonb) as admission_accounts,
       coalesce((select jsonb_agg(distinct jsonb_build_object('type', c.account_type, 'id', c.account_id))
                   from sciscape_private.current_account_claims c
                  where c.key_x = p.key_x), '[]'::jsonb) as current_accounts,
       (select max(c.checked_at) from sciscape_private.account_claims c where c.key_x = p.key_x) as association_checked_at,
       exists (select 1 from sciscape_private.revocations r where r.key_x = p.key_x) as revoked,
       coalesce((select jsonb_agg(l.descriptor order by l.descriptor)
                   from sciscape_private.permitted_locations l
                  where l.publication_id = p.id), '[]'::jsonb) as descriptors,
       coalesce((select jsonb_agg(jsonb_build_object('descriptor', l.descriptor, 'status', l.status,
                                                     'checked_at', l.last_checked_at) order by l.descriptor)
                   from sciscape_private.permitted_locations l
                  where l.publication_id = p.id), '[]'::jsonb) as source_status,
       p.search_text,
       cc.citing_publications,
       cc.citing_publications_24h,
       cc.citing_publications_48h,
       cc.citing_publications_7d,
       coalesce((select jsonb_agg(jsonb_build_object('account', jsonb_build_object('type', n.account_type, 'id', n.account_id),
                                                     'name', n.record ->> 'name') order by n.account_type, n.account_id)
                   from (select distinct on (c.account_type, c.account_id)
                                c.account_type, c.account_id, convert_from(c.claim, 'UTF8')::jsonb as record
                           from sciscape_private.account_claims c
                          where c.key_x = p.key_x
                            and c.invalidated_at is null
                            and not exists (select 1 from sciscape_private.revocations r where r.key_x = c.key_x)
                            and (c.expires_at > now()
                                 or exists (select 1 from sciscape_private.admission_claims ac
                                             where ac.publication_id = p.id and ac.claim_id = c.id))
                          order by c.account_type, c.account_id, (c.expires_at > now()) desc, c.checked_at desc, c.id desc) n
                  where n.record ->> 'name' is not null), '[]'::jsonb) as publisher_names,
       (select min(t.gen_time) from sciscape_private.timestamp_proofs t
         where t.signature_sha256 = sha256(p.signature)) as proven_at,
       coalesce(vc.upvotes, 0) as upvotes,
       coalesce(vc.downvotes, 0) as downvotes,
       coalesce(vc.vote_score, 0) as vote_score,
       (select count(distinct c.source_id)
          from sciscape_private.citations c
          join sciscape_private.visible_catalog v on v.id = c.source_id
          join sciscape_private.publications src on src.id = v.id
         where c.target_key = 'sci:sha256:' || p.id
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb)
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb)
       ) as citing_papers,
       exists (
         select 1 from sciscape_private.citations c
         join sciscape_private.visible_catalog parent on parent.id = substr(c.target_key, 12)
         join sciscape_private.publications pub on pub.id = parent.id
         where c.source_id = p.id and c.target_key like 'sci:sha256:%'
           and not exists (select 1 from sciscape_private.revocations r where r.key_x = parent.key_x)
           and (pub.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
             or pub.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
       ) as has_campaign_parent,
       greatest(p.accepted_at, (select max(v.accepted_at)
          from sciscape_private.citations c
          join sciscape_private.visible_catalog v on v.id = c.source_id
          join sciscape_private.publications src on src.id = v.id
         where c.target_key = 'sci:sha256:' || p.id
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb)
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb)
       )) as campaign_activity_at
  from sciscape_private.publications p
  join sciscape_private.visible_catalog v on v.id = p.id
  join sciscape_private.signing_keys k on k.x = p.key_x
  left join sciscape_private.vote_counts vc on vc.publication_id = p.id
  cross join lateral (
    select count(distinct c.source_id) as citing_publications,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '24 hours') as citing_publications_24h,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '48 hours') as citing_publications_48h,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '7 days') as citing_publications_7d
      from sciscape_private.citations c
      join sciscape_private.visible_catalog s on s.id = c.source_id
     where c.target_key = 'sci:sha256:' || p.id
  ) cc;

comment on view sciscape_catalog_v1.publications is
  'Public catalog entries: admitted, not blocked. Keyset order: accepted_at desc, id desc.';
comment on column sciscape_catalog_v1.publications.id is 'Publication digest (SCI protocol 8.1.1).';
comment on column sciscape_catalog_v1.publications.public_key is 'Signer public JWK from the verified manifest.';
comment on column sciscape_catalog_v1.publications.accepted_at is 'First catalog admission time.';
comment on column sciscape_catalog_v1.publications.proven_at is 'Earliest retained trusted RFC 3161 gen_time for this publication signature; null without a retained proof. Establishes existence by this time, not authorship or creation time.';
comment on column sciscape_catalog_v1.publications.admission_accounts is 'Distinct account objects verified at admission.';
comment on column sciscape_catalog_v1.publications.current_accounts is 'Distinct account objects currently verified (SCI protocol 6.6).';
comment on column sciscape_catalog_v1.publications.publisher_names is 'Display names from the most recently checked current claim per key-account pair, else the lapsed claim this publication was admitted under; not identity identifiers or proof of authorship.';
comment on column sciscape_catalog_v1.publications.revoked is 'Known verified key revocation. false means none known, not proof of none.';
comment on column sciscape_catalog_v1.publications.search_text is 'simple-config tsvector of title, keywords, abstract. Use plfts(simple).';
comment on column sciscape_catalog_v1.publications.citing_publications is 'Distinct public catalog publications citing this one.';

comment on column sciscape_catalog_v1.publications.citing_papers is 'Distinct public citing publications without campaign or workflow categories.';
comment on column sciscape_catalog_v1.publications.campaign_activity_at is 'Latest catalog admission time of this publication or a public non-campaign, non-workflow publication that directly cites it.';

create view sciscape_catalog_v1.citations with (security_barrier = true) as
select c.source_id, c.position, c.target, c.relations, c.reason, c.target_key
  from sciscape_private.citations c
  join sciscape_private.visible_catalog v on v.id = c.source_id;

comment on view sciscape_catalog_v1.citations is
  'Citations of public catalog entries, fields unchanged from SCI protocol 4.4, plus source_id, zero-based position, target_key.';

create view sciscape_catalog_v1.citation_counts with (security_barrier = true) as
select c.target_key, count(distinct c.source_id) as count, now() as refreshed_at
  from sciscape_private.citations c
  join sciscape_private.visible_catalog v on v.id = c.source_id
 group by c.target_key;

comment on view sciscape_catalog_v1.citation_counts is
  'Distinct public citing publications per target_key. Computed on read; refreshed_at is the query time.';

-- One shared snapshot for the homepage and catalog API. Public reads never
-- aggregate the catalog or initiate a refresh.
create table sciscape_private.catalog_totals_cache (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 1,
  refreshed_revision bigint not null default 0,
  publications bigint not null default 0,
  citations bigint not null default 0,
  updated_at timestamptz
);
comment on table sciscape_private.catalog_totals_cache is
  'Derived singleton snapshot; dirty when revision differs from refreshed_revision. Rebuilt after restore.';
insert into sciscape_private.catalog_totals_cache (singleton) values (true);

-- Transactional revisions preserve invalidations committed during a refresh.
-- Statement triggers coalesce bulk publication/citation writes into one increment.
create function sciscape_private.invalidate_catalog_totals()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update sciscape_private.catalog_totals_cache set revision = revision + 1 where singleton;
  return null;
end
$$;

create trigger catalog_totals_changed
  after insert or delete or truncate or update of accepted_at, key_x on sciscape_private.publications
  for each statement execute function sciscape_private.invalidate_catalog_totals();
create trigger catalog_totals_changed
  after insert or delete or truncate or update of source_id, target_key on sciscape_private.citations
  for each statement execute function sciscape_private.invalidate_catalog_totals();
create trigger catalog_totals_changed
  after insert or truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.invalidate_catalog_totals();
-- Retained associations can hide a key through an account/domain block. Routine
-- claim checks, expiry, revocations, votes and timestamp proofs do not affect totals.
-- INSERT statement triggers also fire for ON CONFLICT updates. Use an actual
-- inserted-row trigger here so rechecking an existing claim stays clean.
create trigger catalog_totals_claim_inserted
  after insert on sciscape_private.account_claims
  for each row execute function sciscape_private.invalidate_catalog_totals();
create trigger catalog_totals_changed
  after delete or truncate or update of key_x, account_type, account_id on sciscape_private.account_claims
  for each statement execute function sciscape_private.invalidate_catalog_totals();

create function sciscape_private.refresh_catalog_totals()
returns boolean
language plpgsql
security definer
set search_path = ''
-- Only the single background refresh gets this budget, never public queries.
set work_mem = '64MB'
as $$
declare
  v_cache sciscape_private.catalog_totals_cache%rowtype;
  v_revision bigint;
  v_publications bigint;
  v_citations bigint;
  v_started timestamptz;
begin
  -- Competing refreshes skip immediately; readers keep the previous snapshot.
  if not pg_try_advisory_xact_lock(hashtextextended('sciscape:catalog_totals', 0)) then
    return false;
  end if;
  select * into strict v_cache from sciscape_private.catalog_totals_cache where singleton;
  if v_cache.revision = v_cache.refreshed_revision
     or v_cache.updated_at > clock_timestamp() - interval '5 minutes' then
    return false;
  end if;

  v_started := clock_timestamp();
  -- Read the revision and both counts in ONE MVCC snapshot. Do not hold the
  -- cache row lock while counting: submissions may continue to invalidate it.
  select cache.revision,
         (select count(*) from sciscape_private.visible_catalog),
         (select count(*) from (select distinct c.source_id, c.target_key
                                  from sciscape_private.citations c
                                  join sciscape_private.visible_catalog v on v.id = c.source_id) d)
    into v_revision, v_publications, v_citations
    from sciscape_private.catalog_totals_cache cache where singleton;
  update sciscape_private.catalog_totals_cache
     set publications = v_publications, citations = v_citations,
         refreshed_revision = v_revision, updated_at = v_started
   where singleton;
  return true;
end
$$;

-- Populate once during migration so the first public read has real counts.
select sciscape_private.refresh_catalog_totals();

create view sciscape_catalog_v1.totals with (security_barrier = true) as
select publications, citations, updated_at from sciscape_private.catalog_totals_cache;
comment on view sciscape_catalog_v1.totals is
  'Shared snapshot of public catalog entries and distinct citation pairs. Refreshed when dirty, at most once per five minutes; updated_at is the snapshot time.';

-- Catalog views are read-only. These triggers make PostgreSQL check write
-- privileges (which no API role has) before anything else, so writes fail with
-- permission denied (PostgREST 401/403) instead of a rewrite error (500).
create function sciscape_private.catalog_read_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = '42501', message = 'catalog views are read-only';
end
$$;

create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.publications
  for each row execute function sciscape_private.catalog_read_only();
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.citations
  for each row execute function sciscape_private.catalog_read_only();
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.citation_counts
  for each row execute function sciscape_private.catalog_read_only();
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.totals
  for each row execute function sciscape_private.catalog_read_only();

-- Read-side lookups (private implementations; Worker wrappers below).

-- GET /api/publications/{id}/sources (SCI protocol 8.1.1).
create function sciscape_private.lookup_sources(p_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('descriptors', coalesce(
    (select jsonb_agg(l.descriptor order by l.verified_at desc, l.descriptor)
       from sciscape_private.visible_publications v
       join sciscape_private.permitted_locations l on l.publication_id = v.id
      where v.id = p_id), '[]'::jsonb))
$$;

-- GET /p/{id} and reader block checks: catalog, lookup_only, unknown, blocked.
-- A blocked ID is "blocked" even when it was never registered.
create function sciscape_private.publication_page_state(p_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v sciscape_private.publication_visibility%rowtype;
begin
  if p_id is null or p_id !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid publication id';
  end if;
  if sciscape_private.publication_id_blocked(p_id) then
    return jsonb_build_object('id', p_id, 'state', 'blocked');
  end if;
  select * into v from sciscape_private.publication_visibility pv where pv.id = p_id;
  if not found then
    return jsonb_build_object('id', p_id, 'state', 'unknown');
  elsif v.blocked_by is not null then
    return jsonb_build_object('id', p_id, 'state', 'blocked');
  elsif v.accepted_at is not null then
    return jsonb_build_object('id', p_id, 'state', 'catalog', 'accepted_at', v.accepted_at);
  end if;
  return jsonb_build_object('id', p_id, 'state', 'lookup_only');
end
$$;

-- GET /p/{prefix}: at most 20 matches in hash order, plus has_more.
create function sciscape_private.prefix_lookup(p_prefix text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_rows jsonb;
  v_count integer;
begin
  if p_prefix is null or p_prefix !~ '^[0-9a-f]{12,63}$' then
    raise exception using errcode = '22023', message = 'prefix must be 12-63 lowercase hex characters';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', m.id,
           'state', case when m.accepted_at is null then 'lookup_only' else 'catalog' end,
           'title', m.title) order by m.id), '[]'::jsonb),
         count(*)
    into v_rows, v_count
    from (select v.id, v.accepted_at, p.metadata ->> 'title' as title
            from sciscape_private.visible_publications v
            join sciscape_private.publications p on p.id = v.id
           where v.id >= p_prefix and v.id < p_prefix || 'g'
           order by v.id
           limit 21) m;
  if v_count > 20 then
    v_rows := v_rows - 20;
  end if;
  return jsonb_build_object('matches', v_rows, 'has_more', v_count > 20);
end
$$;

-- GET /api/publications/{id}/timestamps (SCI protocol 8.1.3). Null means 404.
create function sciscape_private.timestamp_file(p_id text)
returns bytea
language sql
stable
security definer
set search_path = ''
as $$
  select string_agg(t.proof, ''::bytea order by t.gen_time, t.id)
    from sciscape_private.visible_catalog v
    join sciscape_private.publications p on p.id = v.id
    join sciscape_private.timestamp_proofs t on t.signature_sha256 = sha256(p.signature)
   where v.id = p_id
$$;

-- Sitemap shards: public catalog entries ordered by (accepted_at, id).
create function sciscape_private.sitemap_shards(p_shard_size integer default 50000)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('part', s.part, 'count', s.n, 'lastmod', s.lastmod) order by s.part), '[]'::jsonb)
    from (select (r.rn - 1) / p_shard_size as part, count(*) as n, max(r.accepted_at) as lastmod
            from (select v.accepted_at, row_number() over (order by v.accepted_at, v.id) as rn
                    from sciscape_private.visible_catalog v) r
           group by 1) s
$$;

create function sciscape_private.sitemap_entries(p_part integer, p_shard_size integer default 50000)
returns table (id text, accepted_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select v.id::text, v.accepted_at
    from sciscape_private.visible_catalog v
   order by v.accepted_at, v.id
  offset greatest(p_part, 0)::bigint * p_shard_size
   limit p_shard_size
$$;

-- Cache validation: change markers the Worker compares before serving cached
-- pages, sitemaps, or citation previews.
create function sciscape_private.cache_versions()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'moderation_event_id', coalesce((select max(b.id) from sciscape_private.block_events b), 0),
    'latest_admission_at', (select max(p.accepted_at) from sciscape_private.publications p),
    'latest_revocation_at', (select max(r.verified_at) from sciscape_private.revocations r),
    'latest_claim_check_at', (select max(c.checked_at) from sciscape_private.account_claims c),
    'vote_event_count', (select count(*) from sciscape_private.vote_events),
    'vote_claim_count', (select count(*) from sciscape_private.vote_claims),
    'latest_claim_invalidation_at', (select max(c.invalidated_at) from sciscape_private.account_claims c),
    'latest_timestamp_proof_id', coalesce((select max(t.id) from sciscape_private.timestamp_proofs t), 0))
$$;

-- Worker API (sciscape_worker_v1), exposed through PostgREST to anon.
-- Each function returns only information that a public route already serves.

create function sciscape_worker_v1.lookup_sources(id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.lookup_sources(id) $$;

create function sciscape_worker_v1.publication_page_state(id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.publication_page_state(id) $$;

create function sciscape_worker_v1.prefix_lookup(prefix text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.prefix_lookup(prefix) $$;

-- Base64 of the file bytes, or null for 404.
create function sciscape_worker_v1.revocation_file(x text, file text)
returns text
language sql
stable
security definer
set search_path = ''
as $$ select translate(encode(sciscape_private.revocation_file(x, file), 'base64'), E'\n', '') $$;

-- Base64 of the concatenated timestamp file, or null for 404.
create function sciscape_worker_v1.timestamp_file(id text)
returns text
language sql
stable
security definer
set search_path = ''
as $$ select translate(encode(sciscape_private.timestamp_file(id), 'base64'), E'\n', '') $$;

create function sciscape_worker_v1.sitemap_shards()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.sitemap_shards(50000) $$;

create function sciscape_worker_v1.sitemap_entries(part integer)
returns table (id text, accepted_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$ select * from sciscape_private.sitemap_entries(part, 50000) $$;

-- Archive dates and pages use the same visible catalog as publications and sitemaps.
create function sciscape_worker_v1.publication_archive_days()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(d order by d.day desc), '[]'::jsonb)
    from (
      select (v.accepted_at at time zone 'UTC')::date as day, count(*) as count
        from sciscape_private.visible_catalog v
       group by 1
    ) d
$$;

create function sciscape_worker_v1.publication_archive_page(day date, page integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with bounds as (
    select day::timestamp at time zone 'UTC' as start_at,
           (day + 1)::timestamp at time zone 'UTC' as end_at,
           100 as page_size
  ), eligible as materialized (
    select v.id, v.accepted_at
      from sciscape_private.visible_catalog v cross join bounds b
     where v.accepted_at >= b.start_at and v.accepted_at < b.end_at
  ), selected as (
    select e.id, e.accepted_at
      from eligible e
     order by e.accepted_at, e.id
    offset (greatest(page, 1)::bigint - 1) * (select page_size from bounds)
     limit (select page_size from bounds)
  )
  select jsonb_build_object(
    'pages', (n.total + b.page_size - 1) / b.page_size,
    'papers', (select coalesce(jsonb_agg(
                         jsonb_build_object('id', e.id, 'title', p.metadata ->> 'title')
                         order by e.accepted_at, e.id), '[]'::jsonb)
                 from selected e join sciscape_private.publications p on p.id = e.id)
  ) from (select count(*) as total from eligible) n cross join bounds b
$$;

create function sciscape_worker_v1.cache_versions()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.cache_versions() $$;

create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.votes
  for each row execute function sciscape_private.catalog_read_only();
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.domain_votes
  for each row execute function sciscape_private.catalog_read_only();
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.account_votes
  for each row execute function sciscape_private.catalog_read_only();
