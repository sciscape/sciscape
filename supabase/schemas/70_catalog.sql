-- Catalog: public read-only views (sciscape_catalog_v1), read-side lookup
-- functions, and the Worker lookup API (sciscape_worker_v1).
--
-- Views run with their owner's privileges and read private tables only through
-- the visibility views in 50_moderation.sql (publications through the
-- catalog_entries security barrier). They call no non-builtin
-- functions, so the anon role needs only SELECT on the views themselves.

-- Visible catalog rows with their cheap fields. This security barrier is what
-- keeps blocked and lookup-only publications away from caller filters: a
-- filter that is not leakproof runs only on rows this view returns.
-- Internal: no API role may read it, and the Worker does not forward it. It
-- lives in sciscape_catalog_v1 only because PostgREST traces view columns to
-- foreign keys (for embedding citations) through exposed schemas only.
create view sciscape_catalog_v1.catalog_entries with (security_barrier = true) as
select p.id,
       p.key_x,
       p.signature,
       k.public_key,
       p.metadata ->> 'title' as title,
       p.metadata ->> 'abstract' as abstract,
       coalesce(p.metadata -> 'categories', '[]'::jsonb) as categories,
       coalesce(p.metadata -> 'keywords', '[]'::jsonb) as keywords,
       coalesce(p.metadata -> 'display', '[]'::jsonb) as display,
       p.accepted_at,
       p.search_text,
       coalesce(vc.upvotes, 0) as upvotes,
       coalesce(vc.downvotes, 0) as downvotes,
       coalesce(vc.vote_score, 0) as vote_score
  from sciscape_private.publications p
  join sciscape_private.visible_catalog v on v.id = p.id
  join sciscape_private.signing_keys k on k.x = p.key_x
  -- Joined here, not in publications: PostgreSQL passes a caller's LIMIT
  -- into this view only when publications reads it as its sole relation.
  left join sciscape_private.vote_counts vc on vc.publication_id = p.id;

comment on view sciscape_catalog_v1.catalog_entries is
  'Internal security barrier for publications: visible catalog rows and their cheap fields. Not readable by API roles.';

-- A plain view over the barrier, so PostgreSQL flattens it into each query:
-- caller filters run on catalog_entries' cheap fields first, and the derived
-- fields below are computed only for rows that pass them, after ORDER BY and
-- LIMIT where possible. As one security-barrier view, every derived field was
-- computed for every catalog entry before any non-leakproof filter or sort,
-- and wide keyset pages exceeded the API statement timeout.
create view sciscape_catalog_v1.publications as
select p.id,
       p.public_key,
       p.title,
       p.abstract,
       p.categories,
       p.keywords,
       p.display,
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
       -- Citation columns read precomputed totals from citation_counts_cache
       -- (maintained incrementally from citation_edges) for all-time reads.
       coalesce((select cc.citing_publications from sciscape_private.citation_counts_cache cc
                  where cc.target_id = p.id), 0::bigint) as citing_publications,
       (select count(*) from sciscape_private.citation_edges e
         where e.target_id = p.id and e.source_accepted_at >= now() - interval '24 hours') as citing_publications_24h,
       (select count(*) from sciscape_private.citation_edges e
         where e.target_id = p.id and e.source_accepted_at >= now() - interval '48 hours') as citing_publications_48h,
       (select count(*) from sciscape_private.citation_edges e
         where e.target_id = p.id and e.source_accepted_at >= now() - interval '7 days') as citing_publications_7d,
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
       p.upvotes,
       p.downvotes,
       p.vote_score,
       coalesce((select cc.citing_papers from sciscape_private.citation_counts_cache cc
                  where cc.target_id = p.id), 0::bigint) as citing_papers,
       -- Build the qualifying source set once. The explicit uncorrelated
       -- lookup avoids charging for the target search once per catalog row.
       p.id in (
         select e.source_id
           from sciscape_private.citation_edges e
          where e.target_id = any (array(
            select pub.id
              from sciscape_private.publications pub
              join sciscape_private.visible_catalog parent on parent.id = pub.id
             where pub.accepted_at is not null
               and not exists (select 1 from sciscape_private.revocations r where r.key_x = parent.key_x)
               and (pub.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
                 or pub.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
          ))
       ) as has_campaign_parent,
       greatest(p.accepted_at, (select cc.latest_paper_accepted_at from sciscape_private.citation_counts_cache cc
                                 where cc.target_id = p.id)) as campaign_activity_at
  from sciscape_catalog_v1.catalog_entries p;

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
  publications bigint not null default 0,
  citations bigint not null default 0,
  updated_at timestamptz
);
comment on table sciscape_private.catalog_totals_cache is
  'Derived public catalog totals. Rebuilt after restore.';
insert into sciscape_private.catalog_totals_cache (singleton) values (true);

-- Separate markers let each derived snapshot refresh independently.
-- Multiple writes in one transaction coalesce without locking another publisher.
create table sciscape_private.catalog_snapshot_dirty (
  snapshot text not null check (snapshot in ('catalog', 'campaign_fields', 'contributors', 'contributors_visibility', 'campaign_activity_visibility', 'homepage_visibility')),
  transaction_id xid8 not null,
  primary key (snapshot, transaction_id)
);
comment on table sciscape_private.catalog_snapshot_dirty is
  'Pending invalidations for each derived totals snapshot. Rebuilt after restore.';
create function sciscape_private.invalidate_catalog_totals()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
  values ('catalog', pg_current_xact_id()), ('campaign_fields', pg_current_xact_id())
  on conflict do nothing;
  return null;
end
$$;

create trigger catalog_totals_changed
  after insert or delete or truncate or update of accepted_at, key_x, metadata on sciscape_private.publications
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
  v_publications bigint;
  v_citations bigint;
  v_started timestamptz;
begin
  -- Competing refreshes skip immediately; readers keep the previous snapshot.
  if not pg_try_advisory_xact_lock(hashtextextended('sciscape:catalog_totals', 0)) then
    return false;
  end if;
  select * into strict v_cache from sciscape_private.catalog_totals_cache where singleton;
  if v_cache.updated_at > clock_timestamp() - interval '5 minutes'
     or (v_cache.updated_at is not null and not exists (
       select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'catalog'
     )) then
    return false;
  end if;

  v_started := clock_timestamp();
  -- The count and marker deletion see the same snapshot. A concurrent change
  -- remains pending, including a transaction that started earlier but commits later.
  with consumed as (
    delete from sciscape_private.catalog_snapshot_dirty where snapshot = 'catalog'
  )
  select (select count(*) from sciscape_private.visible_catalog),
         (select count(*) from (select distinct c.source_id, c.target_key
                                  from sciscape_private.citations c
                                  join sciscape_private.visible_catalog v on v.id = c.source_id) d)
    into v_publications, v_citations;
  update sciscape_private.catalog_totals_cache
     set publications = v_publications, citations = v_citations, updated_at = v_started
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

-- Batch version of publication_page_state for citation target resolution (up to 100 IDs).
create function sciscape_private.publication_page_states(p_ids text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if p_ids is null or cardinality(p_ids) > 100 then
    raise exception using errcode = '22023', message = 'ids must contain at most 100 publication ids';
  end if;
  if cardinality(p_ids) = 0 then
    return '{}'::jsonb;
  end if;
  if exists (select 1 from unnest(p_ids) u(id) where u.id is null or u.id !~ '^[0-9a-f]{64}$') then
    raise exception using errcode = '22023', message = 'invalid publication id';
  end if;

  with requested as materialized (
    select distinct id collate "C" as id from unnest(p_ids) as u(id)
  ), blocked_ids as materialized (
    select b.target_value as id
      from sciscape_private.active_blocks b
     where b.target_type = 'publication'
       and b.target_value in (select id from requested)
  )
  select coalesce(jsonb_object_agg(r.id,
           case
             when bi.id is not null or pv.blocked_by is not null then 'blocked'
             when pv.id is null then 'unknown'
             when pv.accepted_at is not null then 'catalog'
             else 'lookup_only'
           end), '{}'::jsonb)
    into v_result
    from requested r
    left join blocked_ids bi on bi.id = r.id
    left join sciscape_private.publication_visibility pv on pv.id = r.id;

  return v_result;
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

-- Keep the directory in one row so a read never aggregates the catalog.
create table sciscape_private.catalog_contributors_cache (
  singleton boolean primary key default true check (singleton),
  contributors jsonb not null default '[]'::jsonb,
  updated_at timestamptz,
  next_expiry timestamptz
);
comment on table sciscape_private.catalog_contributors_cache is
  'Derived directory of public publisher accounts. Rebuilt after restore.';
insert into sciscape_private.catalog_contributors_cache (singleton) values (true);

-- Removals and invalidations can hide accounts or display names. Hide the old
-- directory immediately and let the next refresh publish the updated list.
create view sciscape_private.visible_contributors_snapshot as
select c.contributors, c.updated_at
  from sciscape_private.catalog_contributors_cache c
 where c.singleton and c.updated_at is not null
   and not exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'contributors_visibility');

-- A pending byline change applies only to snapshots containing that publisher.
create table sciscape_private.homepage_byline_dirty (
  key_x text collate "C" not null,
  transaction_id xid8 not null,
  primary key (key_x, transaction_id)
);

create table sciscape_private.homepage_feed_cache (
  singleton boolean primary key default true check (singleton),
  rows jsonb not null default '[]'::jsonb,
  publisher_keys text[] not null default '{}',
  updated_at timestamptz
);
comment on table sciscape_private.homepage_feed_cache is
  'Derived first page of the latest-publication feed. Rebuilt after restore.';
insert into sciscape_private.homepage_feed_cache (singleton) values (true);

create view sciscape_private.visible_homepage_feed_snapshot as
select c.rows, c.updated_at
  from sciscape_private.homepage_feed_cache c
 where c.singleton and c.updated_at > now() - interval '10 minutes'
   and not exists (
     select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'homepage_visibility'
   )
   and not exists (
     select 1 from sciscape_private.homepage_byline_dirty d where d.key_x = any(c.publisher_keys)
   );

create function sciscape_private.invalidate_catalog_contributors()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Per-key claim and revocation events can affect contributors only when
  -- the key already has an admitted publication. The key index bounds this read.
  if tg_argv[1] = 'published_key' then
    if not exists (
      select 1 from sciscape_private.publications p
       where p.key_x = new.key_x and p.accepted_at is not null
    ) then
      return null;
    end if;
  end if;

  insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
  values (coalesce(tg_argv[0], 'contributors'), pg_current_xact_id())
  on conflict do nothing;
  if tg_argv[0] = 'contributors_visibility' then
    if tg_argv[2] = 'homepage_byline' then
      insert into sciscape_private.homepage_byline_dirty (key_x, transaction_id)
      values (new.key_x, pg_current_xact_id()) on conflict do nothing;
    else
      insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
      values ('homepage_visibility', pg_current_xact_id()) on conflict do nothing;
    end if;
  end if;
  return null;
end
$$;

create trigger contributors_changed
  after insert or update of accepted_at, key_x, metadata on sciscape_private.publications
  for each statement execute function sciscape_private.invalidate_catalog_contributors();
create trigger contributors_removed
  after delete or truncate on sciscape_private.publications
  for each statement execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');
create trigger contributors_publication_changed
  after update of accepted_at, key_x, metadata on sciscape_private.publications
  for each row when (old.accepted_at is not null and
    (new.accepted_at is null or new.key_x is distinct from old.key_x or
      (new.metadata -> 'categories') is distinct from (old.metadata -> 'categories')))
  execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');

create trigger contributors_changed
  after insert on sciscape_private.admission_claims
  for each statement execute function sciscape_private.invalidate_catalog_contributors();
create trigger contributors_removed
  after update or delete or truncate on sciscape_private.admission_claims
  for each statement execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');

create trigger contributors_changed
  after insert or update of checked_at, invalidated_at, expires_at on sciscape_private.account_claims
  for each row execute function sciscape_private.invalidate_catalog_contributors('contributors', 'published_key');
create trigger contributors_removed
  after delete or truncate or update of key_x, account_type, account_id, claim on sciscape_private.account_claims
  for each statement execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');
-- A raw history import can attach an account that is already blocked.
create trigger contributors_blocked_claim_inserted
  after insert on sciscape_private.account_claims
  for each row when (sciscape_private.account_blocked(new.account_type, new.account_id))
  execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility', 'published_key');
create trigger contributors_claim_invalidated
  after update of invalidated_at, expires_at on sciscape_private.account_claims
  for each row when ((new.invalidated_at is not null and new.invalidated_at is distinct from old.invalidated_at)
                      or new.expires_at < old.expires_at)
  execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility', 'published_key', 'homepage_byline');

create trigger contributors_blocked
  after insert on sciscape_private.block_events
  for each row when (new.action = 'block' and new.target_type in ('publication', 'key', 'account', 'domain_pattern'))
  execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');
create trigger contributors_unblocked
  after insert on sciscape_private.block_events
  for each row when (new.action = 'clear' and new.target_type in ('publication', 'key', 'account', 'domain_pattern'))
  execute function sciscape_private.invalidate_catalog_contributors();
create trigger contributors_removed
  after truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');
create trigger contributors_revoked
  after insert on sciscape_private.revocations
  for each row execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility', 'published_key', 'homepage_byline');
create trigger contributors_changed
  after update or delete or truncate on sciscape_private.revocations
  for each statement execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');

-- Homepage activity has a rolling window. Keep its newest result available
-- through ordinary admissions but withdraw it when visibility can narrow.
create table sciscape_private.campaign_field_activity_cache (
  singleton boolean primary key default true check (singleton),
  fields jsonb not null default '[]'::jsonb,
  updated_at timestamptz
);
comment on table sciscape_private.campaign_field_activity_cache is
  'Derived leaders and counts for the homepage campaign sidebar. Rebuilt after restore.';
insert into sciscape_private.campaign_field_activity_cache (singleton) values (true);

create view sciscape_private.visible_campaign_field_activity_snapshot as
select c.fields, c.updated_at
  from sciscape_private.campaign_field_activity_cache c
 where c.singleton and c.updated_at > now() - interval '10 minutes'
   and not exists (
     select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'campaign_activity_visibility'
   );

create function sciscape_private.invalidate_campaign_field_activity()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_argv[0] = 'admitted_campaign' then
    -- Revocations remove charters from the campaign graph. The signing-key
    -- index bounds the lookup to this author's publications.
    if not exists (
      select 1 from sciscape_private.publications p
       where p.key_x = new.key_x and p.accepted_at is not null
         and sciscape_private.is_campaign_categories(p.metadata -> 'categories')
    ) then
      return null;
    end if;
  end if;

  insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
  values ('campaign_activity_visibility', pg_current_xact_id()) on conflict do nothing;
  return null;
end
$$;

create trigger campaign_activity_blocked
  after insert on sciscape_private.block_events
  for each row when (new.action = 'block' and new.target_type in ('publication', 'key', 'account', 'domain_pattern'))
  execute function sciscape_private.invalidate_campaign_field_activity();
-- A retained association with an already-blocked account can hide a key
-- without creating another block event.
create trigger campaign_activity_blocked_claim
  after insert or update of key_x, account_type, account_id on sciscape_private.account_claims
  for each row when (sciscape_private.account_blocked(new.account_type, new.account_id))
  execute function sciscape_private.invalidate_campaign_field_activity();
create trigger campaign_activity_revoked
  after insert on sciscape_private.revocations
  for each row execute function sciscape_private.invalidate_campaign_field_activity('admitted_campaign');
create trigger campaign_activity_revocation_key_changed
  after update of key_x on sciscape_private.revocations
  for each row when (old.key_x is distinct from new.key_x)
  execute function sciscape_private.invalidate_campaign_field_activity();
create trigger campaign_activity_publication_changed
  after update of id, accepted_at, key_x, metadata on sciscape_private.publications
  for each row when (old.accepted_at is not null and
    (new.id is distinct from old.id or new.accepted_at is distinct from old.accepted_at or
     new.key_x is distinct from old.key_x or new.metadata is distinct from old.metadata))
  execute function sciscape_private.invalidate_campaign_field_activity();
create trigger campaign_activity_removed
  after delete or truncate on sciscape_private.publications
  for each statement execute function sciscape_private.invalidate_campaign_field_activity();
create trigger campaign_activity_edited
  after insert or truncate on sciscape_private.campaign_editorial_events
  for each statement execute function sciscape_private.invalidate_campaign_field_activity();
create trigger campaign_activity_edited
  after insert or update or delete or truncate on sciscape_private.campaign_fields
  for each statement execute function sciscape_private.invalidate_campaign_field_activity();
create trigger campaign_activity_edited
  after insert or update or delete or truncate on sciscape_private.campaign_field_subjects
  for each statement execute function sciscape_private.invalidate_campaign_field_activity();

create function sciscape_private.invalidate_homepage_feed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
  values ('homepage_visibility', pg_current_xact_id()) on conflict do nothing;
  return null;
end
$$;

-- Publication cards also carry permitted archive locations.
create trigger homepage_sources_blocked
  after insert on sciscape_private.block_events
  for each row when (new.action = 'block' and new.target_type in ('source', 'source_host'))
  execute function sciscape_private.invalidate_homepage_feed();

create function sciscape_worker_v1.homepage_feed(p_updated_at timestamptz)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select rows from sciscape_private.visible_homepage_feed_snapshot where updated_at = p_updated_at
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
    'latest_timestamp_proof_id', coalesce((select max(t.id) from sciscape_private.timestamp_proofs t), 0),
    'latest_campaign_event_id', coalesce((select max(e.id) from sciscape_private.campaign_editorial_events e), 0),
    'latest_campaign_field_at', (select max(f.updated_at) from sciscape_private.campaign_fields f),
    -- Keep the generation in the cache key even while its list is unavailable.
    'contributors_snapshot_at', (select c.updated_at from sciscape_private.catalog_contributors_cache c where c.singleton),
    'contributors_snapshot_available', exists (select 1 from sciscape_private.visible_contributors_snapshot),
    'campaign_activity_snapshot_at', (select c.updated_at from sciscape_private.campaign_field_activity_cache c where c.singleton),
    'campaign_activity_snapshot_available', exists (select 1 from sciscape_private.visible_campaign_field_activity_snapshot))
$$;

-- The default homepage checks visibility and snapshot generations on each
-- request. Global activity counts are only needed by the live catalog.
create function sciscape_worker_v1.cache_versions(p_homepage boolean)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select case when p_homepage then jsonb_build_object(
    'moderation_event_id', coalesce((select max(b.id) from sciscape_private.block_events b), 0),
    'contributors_snapshot_at', (select c.updated_at from sciscape_private.catalog_contributors_cache c where c.singleton),
    'contributors_snapshot_available', exists (select 1 from sciscape_private.visible_contributors_snapshot),
    'campaign_activity_snapshot_at', (select c.updated_at from sciscape_private.campaign_field_activity_cache c where c.singleton),
    'campaign_activity_snapshot_available', exists (select 1 from sciscape_private.visible_campaign_field_activity_snapshot),
    'homepage_feed_snapshot_at', (select c.updated_at from sciscape_private.homepage_feed_cache c where c.singleton),
    'homepage_feed_snapshot_available', exists (select 1 from sciscape_private.visible_homepage_feed_snapshot)
  ) else sciscape_private.cache_versions() end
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

create function sciscape_worker_v1.publication_page_states(ids text[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.publication_page_states(ids) $$;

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

create function sciscape_worker_v1.cache_versions()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.cache_versions() $$;

create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.ratings
  for each row execute function sciscape_private.catalog_read_only();
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.votes
  for each row execute function sciscape_private.catalog_read_only();
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.domain_votes
  for each row execute function sciscape_private.catalog_read_only();
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.account_votes
  for each row execute function sciscape_private.catalog_read_only();

-- Unique publisher accounts across the paper catalog, independent of feed filters.
create function sciscape_private.compute_catalog_contributors()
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

create function sciscape_private.refresh_catalog_contributors()
returns boolean
language plpgsql
security definer
set search_path = ''
set work_mem = '64MB'
as $$
declare
  v_cache sciscape_private.catalog_contributors_cache%rowtype;
  v_contributors jsonb;
  v_next_expiry timestamptz;
  v_started timestamptz := clock_timestamp();
begin
  if not pg_try_advisory_xact_lock(hashtextextended('sciscape:catalog_contributors', 0)) then
    return false;
  end if;

  select * into strict v_cache from sciscape_private.catalog_contributors_cache where singleton;
  if v_cache.updated_at is not null
     and not exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'contributors_visibility')
     and (v_cache.updated_at > v_started - interval '5 minutes'
          or ((v_cache.next_expiry is null or v_cache.next_expiry > now())
              and not exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'contributors'))) then
    return false;
  end if;

  -- Consume markers in the same database snapshot as the aggregation.
  -- Changes committed during the refresh leave their markers for the next run.
  with consumed as (
    delete from sciscape_private.catalog_snapshot_dirty
     where snapshot in ('contributors', 'contributors_visibility')
  )
  select c.contributors, c.next_expiry into v_contributors, v_next_expiry
    from sciscape_private.compute_catalog_contributors() c;

  update sciscape_private.catalog_contributors_cache
     set contributors = v_contributors, updated_at = v_started, next_expiry = v_next_expiry
   where singleton;
  return true;
end
$$;

select sciscape_private.refresh_catalog_contributors();

-- PostgREST receives the full sorted list as one JSON value. Null means the
-- previous result has been withdrawn and the next background refresh is due.
create function sciscape_worker_v1.catalog_contributors()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select contributors from sciscape_private.visible_contributors_snapshot
$$;

comment on function sciscape_worker_v1.catalog_contributors() is
  'Snapshot of distinct current or admission publisher accounts with public research papers; null while a visibility refresh is pending.';
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.rating_details
  for each row execute function sciscape_private.catalog_read_only();
