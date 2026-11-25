-- Signed campaign snapshots. The signing key and slug own a stable campaign ID.
create table sciscape_private.campaign_events (
  event_id text collate "C" primary key,
  id text collate "C" not null,
  key_x text collate "C" not null references sciscape_private.signing_keys(x),
  slug text collate "C" not null,
  revision integer not null check (revision > 0),
  record bytea not null check (octet_length(record) <= 32768),
  signature bytea not null check (octet_length(signature) = 64),
  claim_id bigint not null references sciscape_private.account_claims(id),
  accepted_at timestamptz not null default clock_timestamp(),
  check (event_id = encode(sha256(record), 'hex')),
  check (id = encode(sha256(convert_to(key_x || ':' || slug, 'UTF8')), 'hex')),
  unique (id, revision)
);
create index campaign_events_key_idx on sciscape_private.campaign_events(key_x);
create trigger campaign_events_immutable before update or delete on sciscape_private.campaign_events
  for each row execute function sciscape_private.vote_event_immutable();

-- Only the Edge Function may call this boundary after verifying the exact bytes.
create function sciscape_private.record_campaign(
  p_record bytea, p_signature bytea, p_claim_ids bigint[], p_requester_ip inet default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v jsonb := sciscape_private.json_bytes(p_record);
  v_x text := sciscape_private.jwk_x(v -> 'public_key');
  v_slug text := v ->> 'slug';
  v_id text := encode(sha256(convert_to(v_x || ':' || v_slug, 'UTF8')), 'hex');
  v_event text := encode(sha256(p_record), 'hex');
  v_revision integer := (v ->> 'revision')::integer;
  v_current sciscape_private.campaign_events%rowtype;
  v_claim bigint;
  v_block jsonb;
begin
  if v ->> 'schema' is distinct from 'sciscape-campaign/0.1'
    or v_slug is null or v_slug !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' or length(v_slug) > 64
    or v_revision is null or v_revision < 1
    or coalesce(v ->> 'status', '') not in ('active', 'paused', 'completed', 'archived')
    or jsonb_typeof(v -> 'publications') is distinct from 'array'
    or octet_length(p_record) > 32768 or p_signature is null or octet_length(p_signature) <> 64 then
    raise exception using errcode = '22023', message = 'invalid campaign';
  end if;
  -- Serializes first submissions, concurrent revisions and revocation for this owner.
  perform 1 from sciscape_private.signing_keys where x = v_x for update;
  if not found then
    return sciscape_private.api_error(422, 'no_qualifying_association', 'A current verified account claim is required', false);
  end if;
  v_block := sciscape_private.check_request_blocks(null, p_requester_ip, '{}', null, v_x);
  if not (v_block ->> 'ok')::boolean then return v_block; end if;
  if exists (select 1 from sciscape_private.revocations where key_x = v_x) then
    return sciscape_private.api_error(422, 'revoked_key', 'Signing key is revoked', false);
  end if;
  select * into v_current from sciscape_private.campaign_events where id = v_id order by revision desc limit 1;
  -- Retries never move the head or its timestamp, even after a newer revision exists.
  if exists (select 1 from sciscape_private.campaign_events where event_id = v_event) then
    return jsonb_build_object('ok', true, 'http_status', 200, 'id', v_id, 'event_id', v_event, 'revision', v_revision, 'created', false);
  end if;
  if v_revision::bigint <> coalesce(v_current.revision::bigint, 0) + 1 then
    return sciscape_private.api_error(409, 'campaign_conflict', 'Read the current campaign and submit its next revision', false);
  end if;
  select c.id into v_claim from sciscape_private.account_claims c
    where c.id = any(p_claim_ids) and c.key_x = v_x
      and (c.account_type = 'domain' or (c.account_type in ('github', 'huggingface') and c.provider_checked_at is not null))
      and c.expires_at > clock_timestamp() and c.invalidated_at is null
    order by c.id desc limit 1;
  if v_claim is null then
    return sciscape_private.api_error(422, 'no_qualifying_association', 'A current verified account claim is required', false);
  end if;
  if jsonb_array_length(v -> 'publications') > 50 or exists (
    select 1 from jsonb_array_elements_text(v -> 'publications') ref
    where ref !~ '^sci:sha256:[0-9a-f]{64}$'
      or not exists (select 1 from sciscape_private.visible_catalog p where p.id = substr(ref, 12))
  ) then
    return sciscape_private.api_error(422, 'invalid_publications', 'Results must reference admitted public publications (at most 50)', false);
  end if;
  if v_current.id is null and (select count(distinct id) from sciscape_private.campaign_events where key_x = v_x) >= 100 then
    return sciscape_private.api_error(422, 'campaign_limit', 'This key has reached the 100 campaign limit', false);
  end if;
  insert into sciscape_private.campaign_events(event_id, id, key_x, slug, revision, record, signature, claim_id)
    values (v_event, v_id, v_x, v_slug, v_revision, p_record, p_signature, v_claim);
  return jsonb_build_object('ok', true, 'http_status', 201, 'id', v_id, 'event_id', v_event, 'revision', v_revision, 'created', true);
end $$;

create view sciscape_private.latest_campaigns as
select distinct on (id) * from sciscape_private.campaign_events order by id, revision desc;

-- Retained claims establish attribution at acceptance, not scientific verification.
-- Invalidated claims, blocked owners and revoked keys hide the campaign and history.
create view sciscape_private.visible_campaigns as
select e.* from sciscape_private.latest_campaigns e
join sciscape_private.account_claims c on c.id = e.claim_id
where c.invalidated_at is null
  and not exists (select 1 from sciscape_private.blocked_signing_keys b where b.key_x = e.key_x)
  and not exists (select 1 from sciscape_private.revocations r where r.key_x = e.key_x);

create view sciscape_catalog_v1.campaigns with (security_barrier = true) as
select e.id, e.event_id, e.key_x, e.slug, e.revision, e.accepted_at as updated_at,
  convert_from(e.record, 'UTF8')::jsonb ->> 'title' as title,
  convert_from(e.record, 'UTF8')::jsonb ->> 'question' as question,
  convert_from(e.record, 'UTF8')::jsonb ->> 'summary' as summary,
  convert_from(e.record, 'UTF8')::jsonb ->> 'status' as status,
  jsonb_build_object('type', c.account_type, 'id', c.account_id) as account,
  convert_from(c.claim, 'UTF8')::jsonb ->> 'name' as publisher_name,
  (select count(*) from jsonb_array_elements_text(convert_from(e.record, 'UTF8')::jsonb -> 'publications') ref
    join sciscape_private.visible_catalog p on p.id = substr(ref, 12)) as publication_count
from sciscape_private.visible_campaigns e
join sciscape_private.account_claims c on c.id = e.claim_id;

create view sciscape_catalog_v1.campaign_updates with (security_barrier = true) as
select e.id, e.event_id, e.revision, e.accepted_at,
  convert_from(e.record, 'UTF8')::jsonb ->> 'title' as title,
  convert_from(e.record, 'UTF8')::jsonb ->> 'question' as question,
  convert_from(e.record, 'UTF8')::jsonb ->> 'summary' as summary,
  convert_from(e.record, 'UTF8')::jsonb ->> 'status' as status,
  replace(encode(e.record, 'base64'), E'\n', '') as record_base64,
  replace(encode(e.signature, 'base64'), E'\n', '') as signature_base64
from sciscape_private.campaign_events e
join sciscape_private.visible_campaigns current on current.id = e.id;

create view sciscape_catalog_v1.campaign_publications with (security_barrier = true) as
select e.id as campaign_id, p.id as publication_id, source.metadata ->> 'title' as title
from sciscape_private.visible_campaigns e
cross join lateral jsonb_array_elements_text(convert_from(e.record, 'UTF8')::jsonb -> 'publications') ref
join sciscape_private.visible_catalog p on p.id = substr(ref, 12)
join sciscape_private.publications source on source.id = p.id;

revoke all on all tables in schema sciscape_private from public, anon, authenticated, service_role;
revoke all on all functions in schema sciscape_private from public, anon, authenticated;
revoke all on function sciscape_private.record_campaign(bytea, bytea, bigint[], inet) from service_role;
grant execute on function sciscape_private.record_campaign(bytea, bytea, bigint[], inet) to service_role;
grant select on all tables in schema sciscape_private to sciscape_operator;
revoke all on sciscape_catalog_v1.campaigns, sciscape_catalog_v1.campaign_updates, sciscape_catalog_v1.campaign_publications from public, anon, authenticated, service_role;
grant select on sciscape_catalog_v1.campaigns, sciscape_catalog_v1.campaign_updates, sciscape_catalog_v1.campaign_publications to anon, authenticated, service_role;
alter table sciscape_private.campaign_events enable row level security;
create policy operator_read on sciscape_private.campaign_events for select to sciscape_operator using (true);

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
    'campaign_event_count', (select count(*) from sciscape_private.campaign_events),
    'vote_event_count', (select count(*) from sciscape_private.vote_events),
    'vote_claim_count', (select count(*) from sciscape_private.vote_claims),
    'latest_claim_invalidation_at', (select max(c.invalidated_at) from sciscape_private.account_claims c),
    'latest_timestamp_proof_id', coalesce((select max(t.id) from sciscape_private.timestamp_proofs t), 0))
$$;
