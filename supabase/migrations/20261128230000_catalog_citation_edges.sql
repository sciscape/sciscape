-- Install the source-driven projection and write hooks without holding trigger
-- DDL locks through the catalog backfill. The public view still uses live joins.
set local lock_timeout = '5s';

-- One pair per public citing source and raw target digest, including targets
-- that have yet to be admitted. Canonical campaign relationships are independent.
create table sciscape_private.citation_edges (
  target_id text collate "C" not null,
  source_id text collate "C" not null,
  source_accepted_at timestamptz not null,
  source_is_campaign boolean not null,
  source_is_workflow boolean not null,
  source_is_paper boolean generated always as (not source_is_campaign and not source_is_workflow) stored,
  primary key (target_id, source_id)
);
comment on table sciscape_private.citation_edges is
  'Derived: distinct citing pairs whose source is in visible_catalog. Rebuilt after restore by refresh_citation_edges(null).';

create index citation_edges_source on sciscape_private.citation_edges (source_id, target_id);
create index citation_edges_target_time on sciscape_private.citation_edges (target_id, source_accepted_at desc, source_id desc);
create index citation_edges_target_papers on sciscape_private.citation_edges (target_id, source_accepted_at desc, source_id desc) where source_is_paper;

-- Acquire the policy lock before modifying a row or the catalog totals revision.
-- Source writes share the lock; blocks and clears change eligibility exclusively.
create function sciscape_private.lock_citation_edge_policy()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'block_events' or tg_op = 'TRUNCATE' then
    perform pg_advisory_xact_lock(hashtextextended('sciscape:citation_edges', 0));
  else
    perform pg_advisory_xact_lock_shared(hashtextextended('sciscape:citation_edges', 0));
  end if;
  return null;
end
$$;

create trigger citation_edges_policy before insert or update or delete or truncate on sciscape_private.publications
  for each statement execute function sciscape_private.lock_citation_edge_policy();
create trigger citation_edges_policy before insert or update or delete or truncate on sciscape_private.citations
  for each statement execute function sciscape_private.lock_citation_edge_policy();
create trigger citation_edges_policy before insert or update or delete or truncate on sciscape_private.account_claims
  for each statement execute function sciscape_private.lock_citation_edge_policy();
create trigger citation_edges_policy before insert or truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.lock_citation_edge_policy();

-- Reconcile outgoing edges for changed sources. All normal callers already
-- hold the policy lock and the catalog totals revision row (see 70_catalog).
-- Null is reserved for bulk rebuilds and uses exclusive policy coordination.
create function sciscape_private.refresh_citation_edges(p_sources text[])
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
  elsif not exists (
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
           coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb as is_workflow
      from sciscape_private.visible_catalog v
      join sciscape_private.publications p on p.id = v.id
     where p_sources is null or v.id = any(p_sources)
  ), fresh as materialized (
    select distinct substr(c.target_key, 12) as target_id, s.id as source_id,
           s.accepted_at, s.is_campaign, s.is_workflow
      from sources s
      join sciscape_private.citations c on c.source_id = s.id
     where c.target_key like 'sci:sha256:%'
  ), removed as (
    delete from sciscape_private.citation_edges e
     where (p_sources is null or e.source_id = any(p_sources))
       and not exists (select 1 from fresh f where f.target_id = e.target_id and f.source_id = e.source_id)
  )
  insert into sciscape_private.citation_edges as e (target_id, source_id, source_accepted_at, source_is_campaign, source_is_workflow)
  select f.target_id, f.source_id, f.accepted_at, f.is_campaign, f.is_workflow
    from fresh f
   where not exists (select 1 from sciscape_private.citation_edges o
                      where o.target_id = f.target_id and o.source_id = f.source_id
                        and (o.source_accepted_at, o.source_is_campaign, o.source_is_workflow)
                            = (f.accepted_at, f.is_campaign, f.is_workflow))
  on conflict (target_id, source_id) do update
     set source_accepted_at = excluded.source_accepted_at,
         source_is_campaign = excluded.source_is_campaign,
         source_is_workflow = excluded.source_is_workflow
   where (e.source_accepted_at, e.source_is_campaign, e.source_is_workflow)
         is distinct from (excluded.source_accepted_at, excluded.source_is_campaign, excluded.source_is_workflow);
end
$$;

create function sciscape_private.citation_edges_publications_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids text[];
begin
  if tg_op = 'INSERT' then
    select array_agg(n.id) into v_ids from new_rows n where n.accepted_at is not null;
  elsif tg_op = 'DELETE' then
    select array_agg(o.id) into v_ids from old_rows o where o.accepted_at is not null;
  else
    select array_agg(n.id) into v_ids
      from new_rows n join old_rows o on o.id = n.id
     where (n.accepted_at, n.key_x, n.metadata) is distinct from (o.accepted_at, o.key_x, o.metadata);
  end if;
  if v_ids is not null then
    perform sciscape_private.refresh_citation_edges(v_ids);
  end if;
  return null;
end
$$;

create trigger citation_edges_inserted after insert on sciscape_private.publications
  referencing new table as new_rows
  for each statement execute function sciscape_private.citation_edges_publications_changed();
create trigger citation_edges_updated after update on sciscape_private.publications
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.citation_edges_publications_changed();
create trigger citation_edges_deleted after delete on sciscape_private.publications
  referencing old table as old_rows
  for each statement execute function sciscape_private.citation_edges_publications_changed();

create function sciscape_private.citation_edges_citations_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids text[];
begin
  if tg_op = 'INSERT' then
    select array_agg(distinct n.source_id) into v_ids from new_rows n where n.target_key like 'sci:sha256:%';
  elsif tg_op = 'DELETE' then
    select array_agg(distinct o.source_id) into v_ids from old_rows o where o.target_key like 'sci:sha256:%';
  else
    -- A relation/description update cannot change an edge. Compare signed
    -- pairs, so a statement that leaves citation membership unchanged skips it.
    with added as (
      select source_id, target_key from new_rows
      except
      select source_id, target_key from old_rows
    ), removed as (
      select source_id, target_key from old_rows
      except
      select source_id, target_key from new_rows
    )
    select array_agg(distinct source_id) into v_ids
      from (select * from added union all select * from removed) changes
     where target_key like 'sci:sha256:%';
  end if;
  if v_ids is not null then
    perform sciscape_private.refresh_citation_edges(v_ids);
  end if;
  return null;
end
$$;

create trigger citation_edges_inserted after insert on sciscape_private.citations
  referencing new table as new_rows
  for each statement execute function sciscape_private.citation_edges_citations_changed();
create trigger citation_edges_updated after update on sciscape_private.citations
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.citation_edges_citations_changed();
create trigger citation_edges_deleted after delete on sciscape_private.citations
  referencing old table as old_rows
  for each statement execute function sciscape_private.citation_edges_citations_changed();

-- A retained claim hides its key only when its account is blocked, so routine
-- claim checks and claims of unblocked accounts refresh nothing.
create function sciscape_private.citation_edges_claims_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids text[];
begin
  if tg_op = 'INSERT' then
    select array_agg(p.id) into v_ids
      from sciscape_private.publications p
     where p.accepted_at is not null
       and p.key_x in (select n.key_x from new_rows n where sciscape_private.account_blocked(n.account_type, n.account_id));
  elsif tg_op = 'DELETE' then
    select array_agg(p.id) into v_ids
      from sciscape_private.publications p
     where p.accepted_at is not null
       and p.key_x in (select o.key_x from old_rows o where sciscape_private.account_blocked(o.account_type, o.account_id));
  else
    -- Old and new versions of rows whose key or account changed.
    with moved as (
      select n.key_x, n.account_type, n.account_id
        from new_rows n join old_rows o on o.id = n.id
       where (o.key_x, o.account_type, o.account_id) is distinct from (n.key_x, n.account_type, n.account_id)
      union all
      select o.key_x, o.account_type, o.account_id
        from new_rows n join old_rows o on o.id = n.id
       where (o.key_x, o.account_type, o.account_id) is distinct from (n.key_x, n.account_type, n.account_id)
    )
    select array_agg(p.id) into v_ids
      from sciscape_private.publications p
     where p.accepted_at is not null
       and p.key_x in (select m.key_x from moved m where sciscape_private.account_blocked(m.account_type, m.account_id));
  end if;
  if v_ids is not null then
    perform sciscape_private.refresh_citation_edges(v_ids);
  end if;
  return null;
end
$$;

create trigger citation_edges_inserted after insert on sciscape_private.account_claims
  referencing new table as new_rows
  for each statement execute function sciscape_private.citation_edges_claims_changed();
create trigger citation_edges_updated after update on sciscape_private.account_claims
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.citation_edges_claims_changed();
create trigger citation_edges_deleted after delete on sciscape_private.account_claims
  referencing old table as old_rows
  for each statement execute function sciscape_private.citation_edges_claims_changed();

-- Re-evaluate only sources that the changed publication, key or account
-- policy could affect. The live visibility rule handles overlapping blocks.
create function sciscape_private.citation_edges_blocks_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids text[];
begin
  if tg_op = 'TRUNCATE' then
    perform sciscape_private.refresh_citation_edges(null);
    return null;
  end if;

  with changed_keys as (
    select b.target_value as key_x from new_rows b where b.target_type = 'key'
    union
    select c.key_x
      from sciscape_private.account_claims c
      join new_rows b on b.target_type = 'account' and b.target_value = c.account_type || ':' || c.account_id
    union
    select c.key_x
      from sciscape_private.account_claims c
      join new_rows b on b.target_type = 'domain_pattern' and c.account_type = 'domain'
                     and right(c.account_id, length(b.target_value) - 1) = substr(b.target_value, 2)
  ), changed_sources as (
    select b.target_value as id from new_rows b where b.target_type = 'publication'
    union
    select p.id from sciscape_private.publications p join changed_keys k on k.key_x = p.key_x
     where p.accepted_at is not null
  )
  select array_agg(id) into v_ids from changed_sources;

  if v_ids is not null then
    perform sciscape_private.refresh_citation_edges(v_ids);
  end if;
  return null;
end
$$;

create trigger citation_edges_inserted after insert on sciscape_private.block_events
  referencing new table as new_rows
  for each statement execute function sciscape_private.citation_edges_blocks_changed();
create trigger citation_edges_truncated after truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.citation_edges_blocks_changed();

-- Bulk removal of sources, claims or citations has no transition table.
create function sciscape_private.citation_edges_sources_truncated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'account_claims' then
    perform sciscape_private.refresh_citation_edges(null);
  else
    delete from sciscape_private.citation_edges;
  end if;
  return null;
end
$$;

create trigger citation_edges_truncated after truncate on sciscape_private.publications
  for each statement execute function sciscape_private.citation_edges_sources_truncated();
create trigger citation_edges_truncated after truncate on sciscape_private.citations
  for each statement execute function sciscape_private.citation_edges_sources_truncated();
create trigger citation_edges_truncated after truncate on sciscape_private.account_claims
  for each statement execute function sciscape_private.citation_edges_sources_truncated();

-- Classification changes also use the totals revision row to order source
-- reconciliation against concurrent citation changes.
drop trigger catalog_totals_changed on sciscape_private.publications;
create trigger catalog_totals_changed
  after insert or delete or truncate or update of accepted_at, key_x, metadata on sciscape_private.publications
  for each statement execute function sciscape_private.invalidate_catalog_totals();

revoke all on table sciscape_private.citation_edges from public, anon, authenticated, service_role;
revoke all on function
  sciscape_private.refresh_citation_edges(text[]),
  sciscape_private.lock_citation_edge_policy(),
  sciscape_private.citation_edges_publications_changed(),
  sciscape_private.citation_edges_citations_changed(),
  sciscape_private.citation_edges_sources_truncated(),
  sciscape_private.citation_edges_claims_changed(),
  sciscape_private.citation_edges_blocks_changed()
from public, anon, authenticated, service_role;
grant select on sciscape_private.citation_edges to sciscape_operator;

alter table sciscape_private.citation_edges enable row level security;
create policy operator_read on sciscape_private.citation_edges for select to sciscape_operator using (true);

notify pgrst, 'reload schema';

-- Admission, claims and moderation share the lock order above. Existing
-- callers and grants keep the same function signatures.
create or replace function sciscape_private.record_submission(
  p_lock_token uuid,
  p_id text,
  p_manifest bytea,
  p_signature bytea,
  p_sci_json bytea,
  p_policy_version text,
  p_locations jsonb,
  p_claim_ids bigint[] default '{}',
  p_qualifying_claim_ids bigint[] default '{}',
  p_citation_target_keys text[] default '{}',
  p_requester_ip inet default null,
  p_proof jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_proven_at timestamptz := (p_proof ->> 'gen_time')::timestamptz;
  v_stored jsonb;
  v_manifest jsonb;
  v_meta jsonb;
  v_x text;
  v_pub sciscape_private.publications%rowtype;
  v_loc jsonb;
  v_desc text;
  v_status text;
  v_checked timestamptz;
  v_reused boolean;
  v_passing jsonb := '[]';
  v_failed jsonb := '[]';
  v_skipped jsonb := '[]';
  v_registered text[] := '{}';
  v_seen text[] := '{}';
  v_blocked_sources integer := 0;
  v_transient integer := 0;
  v_citations jsonb;
  v_qualifying bigint[];
  v_claim_ids bigint[] := coalesce(p_claim_ids, '{}');
  v_qualifying_ids bigint[] := coalesce(p_qualifying_claim_ids, '{}');
  v_keys text[] := coalesce(p_citation_target_keys, '{}');
begin
  -- Coordinate visibility before taking row locks or reading block state.
  perform pg_advisory_xact_lock_shared(hashtextextended('sciscape:citation_edges', 0));
  -- The caller must still own an unexpired verification lock. Holding the row
  -- lock until commit prevents a takeover while this transaction saves results.
  perform 1
    from sciscape_private.verification_locks l
   where l.publication_id = p_id
     and l.owner_token = p_lock_token
     and l.expires_at > clock_timestamp()
     for update;
  if not found then
    return sciscape_private.api_error(409, 'verification_lock_lost',
      'Verification lock expired or is held by another worker', true);
  end if;

  -- Integrity of the verified bytes (no network verification is repeated).
  if p_id is null or p_id !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid publication id';
  end if;
  if p_manifest is null or encode(sha256(p_manifest), 'hex') <> p_id then
    raise exception using errcode = '22023', message = 'manifest bytes do not match publication id';
  end if;
  if p_signature is null or octet_length(p_signature) <> 64 then
    raise exception using errcode = '22023', message = 'signature must be 64 bytes';
  end if;
  v_manifest := sciscape_private.json_bytes(p_manifest);
  if v_manifest ->> 'schema' is distinct from 'sci-publication/0.1' then
    raise exception using errcode = '22023', message = 'unsupported manifest schema';
  end if;
  v_x := sciscape_private.jwk_x(v_manifest -> 'public_key');
  if p_sci_json is null or v_manifest #>> '{files,sci.json,sha256}' is distinct from encode(sha256(p_sci_json), 'hex') then
    raise exception using errcode = '22023', message = 'sci.json bytes do not match manifest';
  end if;
  v_meta := sciscape_private.json_bytes(p_sci_json);
  if jsonb_typeof(v_meta) <> 'object'
     or jsonb_typeof(v_meta -> 'title') is distinct from 'string'
     or jsonb_typeof(v_meta -> 'abstract') is distinct from 'string' then
    raise exception using errcode = '22023', message = 'sci.json lacks title or abstract';
  end if;
  v_citations := coalesce(v_meta -> 'citations', '[]'::jsonb);
  if jsonb_typeof(v_citations) <> 'array' or jsonb_array_length(v_citations) <> cardinality(v_keys) then
    raise exception using errcode = '22023', message = 'citation target keys do not match sci.json citations';
  end if;
  if p_policy_version is null or length(p_policy_version) not between 1 and 64 then
    raise exception using errcode = '22023', message = 'policy version is required';
  end if;
  if p_locations is null or jsonb_typeof(p_locations) <> 'array' or jsonb_array_length(p_locations) = 0 then
    raise exception using errcode = '22023', message = 'at least one location result is required';
  end if;
  if not (v_qualifying_ids <@ v_claim_ids) then
    raise exception using errcode = '22023', message = 'qualifying claims must be a subset of claim ids';
  end if;

  -- Current blocks (DESIGN "Operator blocks"; step 6).
  if p_requester_ip is not null and sciscape_private.requester_blocked(p_requester_ip) then
    return sciscape_private.api_error(403, 'policy_refused', 'Requests from this address are blocked', false, 'requester_blocked');
  end if;
  if sciscape_private.publication_id_blocked(p_id) then
    return sciscape_private.api_error(403, 'policy_refused', 'Publication is blocked', false, 'publication_blocked');
  end if;
  if sciscape_private.key_blocked(v_x) then
    return sciscape_private.api_error(403, 'policy_refused', 'Signing key is blocked', false, 'key_blocked');
  end if;

  -- Classify location results before any write.
  for v_loc in select value from jsonb_array_elements(p_locations) loop
    v_desc := v_loc ->> 'descriptor';
    v_status := coalesce(v_loc ->> 'status', 'ok');
    v_reused := coalesce((v_loc ->> 'reused')::boolean, false);
    v_checked := coalesce((v_loc ->> 'checked_at')::timestamptz, v_now);
    if v_desc is null or v_desc !~ '^https://[^/?#@\s]+(/[^\s]*)?$' or length(v_desc) > 2048 then
      raise exception using errcode = '22023', message = 'invalid descriptor URL';
    end if;
    if v_status not in ('ok', 'unreachable', 'missing', 'invalid') then
      raise exception using errcode = '22023', message = 'invalid location status';
    end if;
    if v_desc = any(v_seen) then
      raise exception using errcode = '22023', message = 'duplicate descriptor';
    end if;
    v_seen := v_seen || v_desc;

    if sciscape_private.source_blocked(v_desc) then
      v_blocked_sources := v_blocked_sources + 1;
      v_skipped := v_skipped || jsonb_build_object('descriptor', v_desc, 'reason', 'source_blocked');
    elsif v_status = 'ok' and v_reused and not exists (
        select 1 from sciscape_private.locations l
         where l.publication_id = p_id and l.descriptor = v_desc and l.status = 'ok') then
      v_skipped := v_skipped || jsonb_build_object('descriptor', v_desc, 'reason', 'reuse_unavailable');
    elsif v_status = 'ok' then
      v_passing := v_passing || jsonb_build_object('descriptor', v_desc, 'checked_at', v_checked, 'reused', v_reused);
    else
      if v_status = 'unreachable' then
        v_transient := v_transient + 1;
      end if;
      v_failed := v_failed || jsonb_build_object('descriptor', v_desc, 'status', v_status,
                                                'checked_at', v_checked, 'detail', left(v_loc ->> 'detail', 500));
      v_skipped := v_skipped || jsonb_build_object('descriptor', v_desc, 'reason', v_status);
    end if;
  end loop;

  -- Failed checks update already registered locations only; they never register.
  update sciscape_private.locations l
     set status = f ->> 'status',
         status_detail = f ->> 'detail',
         last_checked_at = (f ->> 'checked_at')::timestamptz
    from jsonb_array_elements(v_failed) f
   where l.publication_id = p_id and l.descriptor = f ->> 'descriptor';

  if jsonb_array_length(v_passing) = 0 then
    if v_transient > 0 then
      return sciscape_private.api_error(503, 'source_unavailable', 'No submitted location could be retrieved', true);
    elsif v_blocked_sources > 0 and jsonb_array_length(v_failed) = 0 then
      return sciscape_private.api_error(403, 'policy_refused', 'Submitted locations are blocked', false, 'source_blocked');
    end if;
    return sciscape_private.api_error(422, 'no_verified_location', 'No submitted location passed verification', false);
  end if;

  -- Serialize with revocation and other admissions of this key.
  insert into sciscape_private.signing_keys (x, public_key)
  values (v_x, jsonb_build_object('kty', 'OKP', 'crv', 'Ed25519', 'x', v_x))
  on conflict (x) do nothing;
  perform 1 from sciscape_private.signing_keys k where k.x = v_x for update;

  insert into sciscape_private.publications (id, key_x, policy_version)
  values (p_id, v_x, p_policy_version)
  on conflict (id) do nothing;
  select * into v_pub from sciscape_private.publications p where p.id = p_id for update;
  if v_pub.key_x <> v_x then
    return sciscape_private.api_error(409, 'conflicting_state', 'Publication is registered with another key', false);
  end if;

  -- Register passing locations idempotently.
  insert into sciscape_private.locations as l
    (publication_id, descriptor, verified_at, policy_version, status, last_checked_at)
  select p_id, e ->> 'descriptor', (e ->> 'checked_at')::timestamptz, p_policy_version, 'ok', (e ->> 'checked_at')::timestamptz
    from jsonb_array_elements(v_passing) e
  on conflict (publication_id, descriptor) do update
     set verified_at = case when (select (e2 ->> 'reused')::boolean from jsonb_array_elements(v_passing) e2
                                    where e2 ->> 'descriptor' = l.descriptor)
                            then l.verified_at else excluded.verified_at end,
         policy_version = excluded.policy_version,
         status = 'ok',
         status_detail = null,
         last_checked_at = greatest(l.last_checked_at, excluded.last_checked_at);
  select array_agg(e ->> 'descriptor' order by e ->> 'descriptor') into v_registered
    from jsonb_array_elements(v_passing) e;

  -- Existing admission keeps its time and evidence.
  if v_pub.accepted_at is not null then
    return jsonb_build_object('ok', true, 'http_status', 200, 'id', p_id, 'status', 'accepted',
      'created', false, 'accepted_at', v_pub.accepted_at,
      'registered', to_jsonb(v_registered), 'skipped', v_skipped);
  end if;

  if exists (select 1 from sciscape_private.revocations r where r.key_x = v_x) then
    return jsonb_build_object('ok', true, 'http_status', 200, 'id', p_id, 'status', 'locations_recorded',
      'accepted_at', null, 'reason', 'revoked_key',
      'message', 'Locations registered. The signing key is revoked, which prevents new catalog admission.',
      'registered', to_jsonb(v_registered), 'skipped', v_skipped);
  end if;

  if exists (select 1 from unnest(v_claim_ids) i
              where not exists (select 1 from sciscape_private.account_claims c where c.id = i and c.key_x = v_x)) then
    raise exception using errcode = '22023', message = 'claim ids must reference claims of the signing key';
  end if;

  select array_agg(c.id order by c.id) into v_qualifying
    from sciscape_private.account_claims c
   where c.id = any(v_qualifying_ids)
     and (c.account_type = 'domain' or (c.account_type in ('github', 'huggingface') and c.provider_checked_at is not null))
     and c.key_x = v_x
     and c.expires_at > least(v_now, v_proven_at)
     and c.invalidated_at is null;
  if v_qualifying is null then
    return jsonb_build_object('ok', true, 'http_status', 200, 'id', p_id, 'status', 'locations_recorded',
      'accepted_at', null, 'reason', 'no_qualifying_association',
      'message', 'Locations registered. Catalog admission requires a qualifying association. Establish one and submit again.',
      'registered', to_jsonb(v_registered), 'skipped', v_skipped);
  end if;

  -- Admit: the four catalog fields are written together, once.
  update sciscape_private.publications
     set accepted_at = v_now,
         policy_version = p_policy_version,
         manifest = p_manifest,
         signature = p_signature,
         sci_json = p_sci_json,
         metadata = v_meta
   where id = p_id;

  insert into sciscape_private.citations (source_id, position, target, relations, reason, target_key)
  select p_id,
         (e.ord - 1)::integer,
         e.c ->> 'target',
         case when e.c ? 'relations' then array(select jsonb_array_elements_text(e.c -> 'relations')) end,
         e.c ->> 'reason',
         v_keys[e.ord]
    from jsonb_array_elements(v_citations) with ordinality as e(c, ord);

  insert into sciscape_private.admission_claims (publication_id, claim_id)
  select p_id, c.id
    from sciscape_private.account_claims c
   where c.id = any(v_claim_ids)
     and c.key_x = v_x
     and c.expires_at > least(v_now, v_proven_at)
     and c.invalidated_at is null
  on conflict do nothing;

  -- The proof that qualified an expired claim commits with the admission.
  if p_proof is not null then
    v_stored := sciscape_private.record_timestamp_proof(sha256(p_signature), decode(p_proof ->> 'proof', 'hex'),
      v_proven_at, p_proof ->> 'tsa', 'submission', coalesce(p_proof -> 'trust_result', '{}'::jsonb));
    if (v_stored ->> 'ok')::boolean is not true then
      raise exception using errcode = '22023', message = 'timestamp proof was not retained';
    end if;
  end if;

  perform sciscape_private.enqueue_job('timestamp', 'timestamp:' || p_id,
    jsonb_build_object('publication_id', p_id, 'signature_sha256', encode(sha256(p_signature), 'hex')));

  return jsonb_build_object('ok', true, 'http_status', 201, 'id', p_id, 'status', 'accepted',
    'created', true, 'accepted_at', v_now,
    'registered', to_jsonb(v_registered), 'skipped', v_skipped);
end
$$;

create or replace function sciscape_private.record_account_claim(
  p_claim bytea,
  p_signature bytea,
  p_checked_at timestamptz default now(),
  p_proven_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claim jsonb;
  v_x text;
  v_type text;
  v_id text;
  v_expires timestamptz;
  v_row record;
begin
  -- Coordinate visibility before taking row locks or reading block state.
  perform pg_advisory_xact_lock_shared(hashtextextended('sciscape:citation_edges', 0));
  v_claim := sciscape_private.json_bytes(p_claim);
  if v_claim ->> 'schema' is distinct from 'sci-key-claim/0.1'
     or jsonb_typeof(v_claim -> 'account') is distinct from 'object'
     or (select array_agg(k collate "C" order by k collate "C") from jsonb_object_keys(v_claim -> 'account') k)
        <> array['id', 'type']::text[]
     or jsonb_typeof(v_claim -> 'account' -> 'type') <> 'string'
     or jsonb_typeof(v_claim -> 'account' -> 'id') <> 'string'
     or jsonb_typeof(v_claim -> 'expires') is distinct from 'string' then
    raise exception using errcode = '22023', message = 'invalid claim record';
  end if;
  if p_signature is null or octet_length(p_signature) <> 64 then
    raise exception using errcode = '22023', message = 'signature must be 64 bytes';
  end if;
  v_x := sciscape_private.jwk_x(v_claim -> 'public_key');
  v_type := v_claim #>> '{account,type}';
  v_id := v_claim #>> '{account,id}';
  v_expires := (v_claim ->> 'expires')::timestamptz;
  if v_type = 'domain' and not sciscape_private.is_domain_identifier(v_id) then
    raise exception using errcode = '22023', message = 'invalid domain account identifier';
  end if;

  if v_expires <= least(now(), p_proven_at) then
    return sciscape_private.api_error(422, 'claim_expired', 'Claim has expired', false);
  end if;
  -- A blocked account must not gain an association (DESIGN "Operator blocks").
  if sciscape_private.account_blocked(v_type, v_id) then
    return sciscape_private.api_error(403, 'policy_refused', 'Account is blocked', false, 'account_blocked');
  end if;

  insert into sciscape_private.signing_keys (x, public_key)
  values (v_x, jsonb_build_object('kty', 'OKP', 'crv', 'Ed25519', 'x', v_x))
  on conflict (x) do nothing;
  perform 1 from sciscape_private.signing_keys k where k.x = v_x for update;

  if exists (select 1 from sciscape_private.revocations r where r.key_x = v_x) then
    return sciscape_private.api_error(422, 'revoked_key', 'Signing key is revoked', false);
  end if;

  insert into sciscape_private.account_claims as c
    (key_x, account_type, account_id, claim, signature, expires_at, first_verified_at, checked_at)
  values (v_x, v_type, v_id, p_claim, p_signature, v_expires, p_checked_at, p_checked_at)
  on conflict (key_x, account_type, account_id, claim_sha256) do update
     set checked_at = greatest(c.checked_at, excluded.checked_at),
         invalidated_at = null
  returning c.id, (c.xmax = 0) as created into v_row;

  return jsonb_build_object('ok', true, 'claim_id', v_row.id, 'created', v_row.created,
    'key_x', v_x, 'account', jsonb_build_object('type', v_type, 'id', v_id), 'expires_at', v_expires);
end
$$;

create or replace function sciscape_private.set_block(
  p_action text,
  p_target_type text,
  p_target_value text,
  p_reason text,
  p_operator text default session_user
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_value text := sciscape_private.normalize_block_target(p_target_type, p_target_value);
  v_active boolean;
  v_id bigint;
begin
  -- Coordinate visibility before taking row locks or reading block state.
  perform pg_advisory_xact_lock(hashtextextended('sciscape:citation_edges', 0));
  if p_action not in ('block', 'clear') then
    raise exception using errcode = '22023', message = 'action must be block or clear';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('block:' || p_target_type || ':' || v_value, 0));
  select exists (select 1 from sciscape_private.active_blocks b
                  where b.target_type = p_target_type and b.target_value = v_value) into v_active;
  if (p_action = 'block') = v_active then
    return jsonb_build_object('ok', true, 'changed', false, 'target_type', p_target_type, 'target_value', v_value,
                              'active', v_active);
  end if;
  insert into sciscape_private.block_events (target_type, target_value, action, reason, operator)
  values (p_target_type, v_value, p_action, p_reason, p_operator)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'changed', true, 'event_id', v_id, 'target_type', p_target_type,
                            'target_value', v_value, 'active', p_action = 'block');
end
$$;
