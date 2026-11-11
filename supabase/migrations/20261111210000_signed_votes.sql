-- Signed opinions and retained admission evidence. Domains are policy, not signed vote fields.
create table sciscape_private.vote_events (
  id text collate "C" primary key,
  publication_id text collate "C" not null references sciscape_private.publications(id),
  key_x text collate "C" not null references sciscape_private.signing_keys(x),
  revision integer not null check (revision > 0),
  value smallint not null check (value in (-1, 0, 1)),
  record bytea not null check (octet_length(record) <= 16384),
  signature bytea not null check (octet_length(signature) = 64),
  accepted_at timestamptz not null default clock_timestamp(),
  constraint vote_events_hash check (id = encode(sha256(record), 'hex')),
  unique (publication_id, key_x, revision),
  unique (publication_id, key_x, id)
);

create table sciscape_private.vote_claims (
  vote_id text collate "C" not null references sciscape_private.vote_events(id),
  claim_id bigint not null references sciscape_private.account_claims(id),
  primary key (vote_id, claim_id)
);

create index vote_claims_claim_idx on sciscape_private.vote_claims (claim_id);

create table sciscape_private.current_votes (
  publication_id text collate "C" not null,
  key_x text collate "C" not null,
  vote_id text collate "C" not null,
  primary key (publication_id, key_x),
  foreign key (publication_id, key_x, vote_id) references sciscape_private.vote_events(publication_id, key_x, id)
);

create function sciscape_private.vote_event_immutable()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception using errcode = '55000', message = 'vote evidence is immutable';
end $$;
create trigger vote_events_immutable before update or delete on sciscape_private.vote_events
  for each row execute function sciscape_private.vote_event_immutable();
create trigger vote_claims_immutable before update or delete on sciscape_private.vote_claims
  for each row execute function sciscape_private.vote_event_immutable();

-- Hosted accounts retained by the current opinion remain discoverable after expiry/invalidation.
create function sciscape_private.vote_account_hints(p_publication_id text, p_key_x text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('type', 'domain', 'id', a.account_id) order by a.account_id), '[]'::jsonb)
    from (select distinct c.account_id
            from sciscape_private.current_votes v
            join sciscape_private.vote_claims vc on vc.vote_id = v.vote_id
            join sciscape_private.account_claims c on c.id = vc.claim_id
           where v.publication_id = p_publication_id and v.key_x = p_key_x
             and c.key_x = p_key_x and c.account_type = 'domain') a
$$;

-- The edge verifies exact JSON bytes, signature and PSL qualification before this boundary.
create function sciscape_private.record_vote(
  p_record bytea, p_signature bytea, p_claim_ids bigint[], p_requester_ip inet default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v jsonb := sciscape_private.json_bytes(p_record);
  v_id text := encode(sha256(p_record), 'hex');
  v_pub text := substr(v ->> 'target', 12);
  v_x text := sciscape_private.jwk_x(v -> 'public_key');
  v_revision integer := (v ->> 'revision')::integer;
  v_value integer := (v ->> 'value')::integer;
  v_current sciscape_private.vote_events%rowtype;
  v_claims bigint[];
  v_block jsonb;
begin
  if v ->> 'schema' is distinct from 'sciscape-vote/0.1'
     or (v ->> 'target') !~ '^sci:sha256:[0-9a-f]{64}$'
     or v_revision is null or v_revision < 1 or v_value is null or v_value not in (-1, 0, 1)
     or octet_length(p_record) > 16384 or p_signature is null or octet_length(p_signature) <> 64 then
    raise exception using errcode = '22023', message = 'invalid vote record';
  end if;
  -- Key row serializes concurrent votes (including the first vote) and revocation.
  perform 1 from sciscape_private.signing_keys where x = v_x for update;
  if not found then
    return sciscape_private.api_error(422, 'no_qualifying_association', 'A current qualifying domain claim is required', false);
  end if;
  v_block := sciscape_private.check_request_blocks(v_pub, p_requester_ip, '{}', null, v_x);
  if not (v_block ->> 'ok')::boolean then return v_block; end if;
  if not exists (select 1 from sciscape_private.visible_catalog where id = v_pub) then
    return sciscape_private.api_error(404, 'not_found', 'Target must be an admitted public publication', false);
  end if;
  if exists (select 1 from sciscape_private.revocations where key_x = v_x) then
    return sciscape_private.api_error(422, 'revoked_key', 'Signing key is revoked', false);
  end if;
  select e.* into v_current from sciscape_private.current_votes c
    join sciscape_private.vote_events e on e.id = c.vote_id
    where c.publication_id = v_pub and c.key_x = v_x;
  if v_current.id is distinct from v_id and v_revision <= v_current.revision then
    return sciscape_private.api_error(409, 'vote_conflict', 'Revision must exceed the current vote revision', false);
  end if;
  if v_value = 0 and v_current.id is null then
    return sciscape_private.api_error(422, 'no_vote', 'There is no vote to withdraw', false);
  end if;
  if v_value <> 0 then
    select array_agg(c.id) into v_claims from sciscape_private.account_claims c
      where c.id = any(p_claim_ids) and c.key_x = v_x and c.account_type = 'domain'
        and c.expires_at > clock_timestamp() and c.invalidated_at is null;
    if v_claims is null and v_current.id is distinct from v_id then
      return sciscape_private.api_error(422, 'no_qualifying_association', 'A current qualifying domain claim is required', false);
    end if;
  end if;
  if v_current.id = v_id then
    -- Exact retries can add freshly verified policy evidence without changing the signed opinion.
    insert into sciscape_private.vote_claims(vote_id, claim_id)
      select v_id, unnest(v_claims) on conflict do nothing;
    return jsonb_build_object('ok', true, 'http_status', 200, 'id', v_id, 'revision', v_revision, 'created', false);
  end if;
  insert into sciscape_private.vote_events(id, publication_id, key_x, revision, value, record, signature)
    values (v_id, v_pub, v_x, v_revision, v_value, p_record, p_signature);
  insert into sciscape_private.vote_claims(vote_id, claim_id) select v_id, unnest(v_claims);
  insert into sciscape_private.current_votes(publication_id, key_x, vote_id) values (v_pub, v_x, v_id)
    on conflict (publication_id, key_x) do update set vote_id = excluded.vote_id;
  return jsonb_build_object('ok', true, 'http_status', 201, 'id', v_id, 'revision', v_revision, 'created', true);
end $$;

-- Public opinions include withdrawn/revoked votes for audit, but respect moderation.
create view sciscape_private.visible_votes as
select e.*, exists (select 1 from sciscape_private.revocations r where r.key_x = e.key_x) as revoked
  from sciscape_private.current_votes c
  join sciscape_private.vote_events e on e.id = c.vote_id
  join sciscape_private.visible_catalog p on p.id = e.publication_id
 where not exists (select 1 from sciscape_private.blocked_signing_keys b where b.key_x = e.key_x);

-- Count each key once per verified domain even when several renewed claims were retained.
-- Claim expiry alone does not erase historical acceptance. Failed rechecks do suspend it.
create view sciscape_private.eligible_vote_domains as
select distinct v.publication_id, v.id as vote_id, v.key_x, c.account_id as domain, v.value
  from sciscape_private.visible_votes v
  join sciscape_private.vote_claims vc on vc.vote_id = v.id
  join sciscape_private.account_claims c on c.id = vc.claim_id
  join sciscape_private.publications p on p.id = v.publication_id
 where v.value <> 0 and not v.revoked and c.invalidated_at is null and v.key_x <> p.key_x
   and not exists (
     select 1 from sciscape_private.account_claims author
      where author.key_x = p.key_x and author.account_type = 'domain' and author.account_id = c.account_id
   );

create view sciscape_private.domain_votes as
select publication_id, domain, sign(sum(value))::integer as value
  from sciscape_private.eligible_vote_domains group by publication_id, domain;

create view sciscape_private.vote_counts as
select publication_id, count(*) filter (where value = 1) as upvotes,
       count(*) filter (where value = -1) as downvotes, sum(value)::bigint as vote_score
  from sciscape_private.domain_votes group by publication_id;

create view sciscape_catalog_v1.votes with (security_barrier = true) as
select v.id, v.publication_id, v.key_x, v.revision, v.value, v.accepted_at, v.revoked,
       convert_from(v.record, 'UTF8')::jsonb ->> 'reason' as reason,
       convert_from(v.record, 'UTF8')::jsonb ->> 'review' as review,
       replace(encode(v.record, 'base64'), E'\n', '') as record_base64,
       replace(encode(v.signature, 'base64'), E'\n', '') as signature_base64,
       coalesce((select jsonb_agg(d.domain order by d.domain)
         from sciscape_private.eligible_vote_domains d where d.vote_id = v.id), '[]'::jsonb) as eligible_domains,
       coalesce((select jsonb_agg(jsonb_build_object('account', jsonb_build_object('type', 'domain', 'id', n.account_id),
                                                     'name', n.record ->> 'name') order by n.account_id)
                   from (select distinct on (c.account_id) c.account_id, convert_from(c.claim, 'UTF8')::jsonb as record
                           from sciscape_private.vote_claims vc
                           join sciscape_private.account_claims c on c.id = vc.claim_id
                          where vc.vote_id = v.id and c.invalidated_at is null
                            and exists (select 1 from sciscape_private.eligible_vote_domains d
                                         where d.vote_id = v.id and d.domain = c.account_id)
                          order by c.account_id, c.checked_at desc, c.id desc) n
                  where n.record ->> 'name' is not null), '[]'::jsonb) as publisher_names
  from sciscape_private.visible_votes v;

create view sciscape_catalog_v1.domain_votes with (security_barrier = true) as
select * from sciscape_private.domain_votes;

create or replace function sciscape_private.schedule_source_rechecks(p_older_than interval default '7 days', p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  v_loc record;
  v_claim record;
begin
  for v_loc in
    select l.publication_id, l.descriptor
      from sciscape_private.locations l
     where l.last_checked_at < now() - p_older_than
     order by l.last_checked_at
     limit p_limit
  loop
    perform sciscape_private.enqueue_job('source_recheck', 'source_recheck:' || v_loc.publication_id || ':' || v_loc.descriptor,
      jsonb_build_object('publication_id', v_loc.publication_id, 'descriptor', v_loc.descriptor), true);
    v_count := v_count + 1;
  end loop;

  -- A fully lapsed claim still credits publications admitted under it, so
  -- check that it is still hosted. Stamped here so a dead host is not retried every run.
  for v_claim in
    select c.key_x, c.account_type, c.account_id, max(c.expires_at) as expires_at
      from sciscape_private.account_claims c
     where c.invalidated_at is null
       and not exists (select 1 from sciscape_private.revocations r where r.key_x = c.key_x)
     group by c.key_x, c.account_type, c.account_id
    having max(c.expires_at) <= now()
       and max(c.checked_at) < now() - p_older_than
       and bool_or(exists (select 1 from sciscape_private.admission_claims ac where ac.claim_id = c.id)
         or exists (select 1 from sciscape_private.vote_claims vc where vc.claim_id = c.id))
     order by max(c.checked_at)
     limit p_limit
  loop
    update sciscape_private.account_claims c
       set checked_at = now()
     where c.key_x = v_claim.key_x and c.account_type = v_claim.account_type and c.account_id = v_claim.account_id
       and c.invalidated_at is null;
    perform sciscape_private.enqueue_job('source_recheck',
      'claim_recheck:' || v_claim.key_x || ':' || v_claim.account_type || ':' || v_claim.account_id,
      jsonb_build_object('key_x', v_claim.key_x, 'expires', v_claim.expires_at,
        'account', jsonb_build_object('type', v_claim.account_type, 'id', v_claim.account_id)), true);
    v_count := v_count + 1;
  end loop;
  return v_count;
end
$$;


-- Catalog: public read-only views (sciscape_catalog_v1), read-side lookup
-- functions, and the Worker lookup API (sciscape_worker_v1).
--
-- Views run with their owner's privileges and read private tables only through
-- the visibility views in 50_moderation.sql. They call no non-builtin
-- functions, so the anon role needs only SELECT on the views themselves.

create or replace view sciscape_catalog_v1.publications with (security_barrier = true) as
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
       coalesce(vc.vote_score, 0) as vote_score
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


create or replace function sciscape_private.cache_versions()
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


create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.votes
  for each row execute function sciscape_private.catalog_read_only();
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.domain_votes
  for each row execute function sciscape_private.catalog_read_only();

-- Privileges for the new objects only; preserve the ACL order of existing objects.
revoke all on sciscape_private.vote_events, sciscape_private.vote_claims, sciscape_private.current_votes,
 sciscape_private.visible_votes, sciscape_private.eligible_vote_domains, sciscape_private.domain_votes,
 sciscape_private.vote_counts, sciscape_catalog_v1.votes, sciscape_catalog_v1.domain_votes
 from public, anon, authenticated, service_role;
revoke all on function sciscape_private.record_vote(bytea, bytea, bigint[], inet) from public, anon, authenticated;
revoke all on function sciscape_private.vote_event_immutable() from public, anon, authenticated, service_role;
grant execute on function sciscape_private.record_vote(bytea, bytea, bigint[], inet) to service_role;
grant select on sciscape_catalog_v1.votes, sciscape_catalog_v1.domain_votes to anon, authenticated, service_role;
grant select on sciscape_private.vote_events, sciscape_private.vote_claims, sciscape_private.current_votes,
 sciscape_private.visible_votes, sciscape_private.eligible_vote_domains, sciscape_private.domain_votes,
 sciscape_private.vote_counts to sciscape_operator;
alter table sciscape_private.vote_events enable row level security;
create policy operator_read on sciscape_private.vote_events for select to sciscape_operator using (true);

alter table sciscape_private.vote_claims enable row level security;
create policy operator_read on sciscape_private.vote_claims for select to sciscape_operator using (true);

alter table sciscape_private.current_votes enable row level security;
create policy operator_read on sciscape_private.current_votes for select to sciscape_operator using (true);

revoke all on function sciscape_private.vote_account_hints(text, text) from public, anon, authenticated;
grant execute on function sciscape_private.vote_account_hints(text, text) to service_role;
