-- Editorial assessments are independent of votes and account claims.
-- A database administrator provisions grants. Retiring a grant stops writes
-- without changing attribution on existing events.
create table sciscape_private.rating_grants (
  id uuid primary key default gen_random_uuid(),
  key_x text collate "C" not null check (key_x ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'),
  rubric text collate "C" not null check (rubric = 'discovery/0.1'),
  rater_name text not null check (length(btrim(rater_name)) between 1 and 80),
  granted_at timestamptz not null default clock_timestamp(),
  retired_at timestamptz check (retired_at >= granted_at)
);
create unique index rating_grants_active on sciscape_private.rating_grants(key_x, rubric)
  where retired_at is null;

create table sciscape_private.rating_events (
  id text collate "C" primary key,
  publication_id text collate "C" not null references sciscape_private.publications(id),
  key_x text collate "C" not null references sciscape_private.signing_keys(x),
  authorization_id uuid not null references sciscape_private.rating_grants(id),
  rater_name text not null,
  schema_version text not null check (schema_version = 'sciscape-rating/0.1'),
  rubric text collate "C" not null,
  model text collate "C" not null check (length(model) between 1 and 128),
  run_id uuid not null,
  assessed_at timestamptz not null,
  accepted_at timestamptz not null default clock_timestamp(),
  revision integer not null check (revision > 0),
  supersedes_id text collate "C" references sciscape_private.rating_events(id),
  assessment jsonb not null,
  record bytea not null check (octet_length(record) <= 16384),
  signature bytea not null check (octet_length(signature) = 64),
  check (id = encode(sha256(record), 'hex')),
  unique (publication_id, rubric, model, key_x, revision)
);
create index rating_events_model_feed on sciscape_private.rating_events(rubric, model, accepted_at desc, id desc);
create index rating_events_signer on sciscape_private.rating_events(key_x, publication_id);
create index rating_events_run on sciscape_private.rating_events(run_id);

create function sciscape_private.rating_event_immutable()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception using errcode = '55000', message = 'rating evidence is immutable';
end $$;
create trigger rating_events_immutable before update or delete on sciscape_private.rating_events
  for each row execute function sciscape_private.rating_event_immutable();

-- As for votes, only the Edge Function verifies the exact bytes and signature.
-- Derive every signed column from those bytes. Admission and revision checks
-- share a transaction with the insert.
create function sciscape_private.record_rating(p_record bytea, p_signature bytea, p_requester_ip inet)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v jsonb := sciscape_private.json_bytes(p_record);
  v_id text := encode(sha256(p_record), 'hex');
  v_pub text := substr(v ->> 'target', 12);
  v_x text := sciscape_private.jwk_x(v -> 'public_key');
  v_revision integer := (v ->> 'revision')::integer;
  a jsonb := v -> 'assessment';
  g sciscape_private.rating_grants%rowtype;
  prior sciscape_private.rating_events%rowtype;
  v_block jsonb;
  v_time timestamptz;
begin
  if v ->> 'schema' is distinct from 'sciscape-rating/0.1'
     or (v ->> 'target') !~ '^sci:sha256:[0-9a-f]{64}$'
     or v_revision is null or v_revision < 1 or octet_length(p_record) > 16384
     or p_signature is null or octet_length(p_signature) <> 64 then
    raise exception using errcode = '22023', message = 'invalid rating record';
  end if;
  select * into g from sciscape_private.rating_grants
    where key_x = v_x and rubric = a ->> 'rubric' and retired_at is null
      and granted_at <= clock_timestamp() for share;
  if not found then
    return sciscape_private.api_error(403, 'unauthorized_rater', 'No active grant for this key and rubric', false);
  end if;

  -- The same row lock used by record_revocation serializes concurrent first
  -- submissions and revisions, including when the key has no account claim.
  insert into sciscape_private.signing_keys(x, public_key) values (v_x, v -> 'public_key')
    on conflict (x) do nothing;
  perform 1 from sciscape_private.signing_keys where x = v_x for update;
  v_block := sciscape_private.check_request_blocks(v_pub, p_requester_ip, '{}', null, v_x);
  if not (v_block ->> 'ok')::boolean then return v_block; end if;
  if exists (select 1 from sciscape_private.revocations where key_x = v_x) then
    return sciscape_private.api_error(403, 'revoked_key', 'Signing key is revoked', false);
  end if;
  if not exists (select 1 from sciscape_private.visible_catalog where id = v_pub) then
    return sciscape_private.api_error(404, 'not_found', 'Target must be an admitted public publication', false);
  end if;
  select * into prior from sciscape_private.rating_events
    where publication_id = v_pub and rubric = a ->> 'rubric' and model = a ->> 'model' and key_x = v_x
    order by revision desc limit 1;
  if prior.id = v_id then
    return jsonb_build_object('ok', true, 'http_status', 200, 'id', v_id,
      'revision', v_revision, 'accepted_at', prior.accepted_at);
  elsif v_revision <= prior.revision then
    return sciscape_private.api_error(409, 'rating_conflict', 'Revision must exceed the current rating revision', false);
  end if;

  insert into sciscape_private.rating_events(id, publication_id, key_x, authorization_id, rater_name,
    schema_version, rubric, model, run_id, assessed_at, revision, supersedes_id, assessment, record, signature)
  values (v_id, v_pub, v_x, g.id, g.rater_name, v ->> 'schema', a ->> 'rubric', a ->> 'model',
    (v ->> 'run_id')::uuid, (v ->> 'assessed_at')::timestamptz, v_revision, prior.id, a, p_record, p_signature)
  returning accepted_at into v_time;
  return jsonb_build_object('ok', true, 'http_status', 201, 'id', v_id,
    'revision', v_revision, 'accepted_at', v_time);
end $$;

create view sciscape_catalog_v1.ratings with (security_barrier = true) as
select e.id, e.publication_id, e.key_x, e.rater_name, e.schema_version, e.rubric, e.model,
       e.run_id, e.assessed_at, e.accepted_at, e.revision, e.supersedes_id, e.assessment,
       replace(encode(e.record, 'base64'), E'\n', '') as record_base64,
       replace(encode(e.signature, 'base64'), E'\n', '') as signature_base64
  from sciscape_private.rating_events e
  join sciscape_private.visible_catalog p on p.id = e.publication_id
 where not exists (select 1 from sciscape_private.rating_events newer
                    where newer.publication_id = e.publication_id and newer.key_x = e.key_x
                      and newer.rubric = e.rubric and newer.model = e.model and newer.revision > e.revision)
   and not exists (select 1 from sciscape_private.revocations r where r.key_x = e.key_x)
   and not exists (select 1 from sciscape_private.blocked_signing_keys b where b.key_x = e.key_x);

-- Initial public signing key for the Discovery Rater. No account or voting rights.
insert into sciscape_private.rating_grants(id, key_x, rubric, rater_name)
values ('0c00133d-0693-4330-960e-3f2b4620f407', 'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY',
        'discovery/0.1', 'Discovery Rater');

-- Independent repeat ratings use a second signer so both passes remain visible.
insert into sciscape_private.rating_grants(id, key_x, rubric, rater_name)
values ('105a149f-a449-4dd7-bffd-cab707431b69', 'jaBl6dC9dH19q73VBwSSwYF7L0UF_aeoT0XZaDlb6tI',
        'discovery/0.1', 'Discovery Rater (replicate)');

-- Keep a narrow ordering index, including publications with no assessment.
-- Admission and rating triggers also rebuild it on restore, in either revision order.
create table sciscape_private.discovery_order (
  publication_id text collate "C" primary key references sciscape_private.publications(id) on delete cascade,
  accepted_at timestamptz not null,
  score integer not null default -1 check (score between -1 and 20),
  revision integer not null default 0
);
create index discovery_order_rank on sciscape_private.discovery_order(score desc, accepted_at desc, publication_id desc);
alter table sciscape_private.discovery_order enable row level security;
create policy operator_read on sciscape_private.discovery_order for select to sciscape_operator using (true);
revoke all on sciscape_private.discovery_order from public, anon, authenticated, service_role;
grant select on sciscape_private.discovery_order to sciscape_operator;

create function sciscape_private.discovery_total(a jsonb)
returns integer language sql immutable set search_path = '' as $$
  select (a #>> '{scores,consequence,score}')::integer
       + (a #>> '{scores,surprise,score}')::integer
       + (a #>> '{scores,leverage,score}')::integer
       + (a #>> '{scores,insight,score}')::integer
       + (a #>> '{scores,wow,score}')::integer
$$;

create function sciscape_private.discovery_enabled()
returns boolean language sql stable set search_path = '' as $$
  select not exists (select 1 from sciscape_private.revocations where key_x = 'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY')
     and not exists (select 1 from sciscape_private.blocked_signing_keys where key_x = 'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY')
$$;

create function sciscape_private.sync_discovery_order()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'rating_events' then
    insert into sciscape_private.discovery_order as d(publication_id, accepted_at, score, revision)
      select p.id, p.accepted_at, sciscape_private.discovery_total(new.assessment), new.revision
        from sciscape_private.publications p
       where p.id = new.publication_id and p.accepted_at is not null
      on conflict (publication_id) do update set score = excluded.score, revision = excluded.revision
       where d.revision < excluded.revision;
  elsif new.accepted_at is not null then
    insert into sciscape_private.discovery_order(publication_id, accepted_at)
      values (new.id, new.accepted_at)
      on conflict (publication_id) do update set accepted_at = excluded.accepted_at;
  end if;
  return null;
end
$$;
revoke all on function sciscape_private.discovery_total(jsonb), sciscape_private.discovery_enabled(),
  sciscape_private.sync_discovery_order() from public, anon, authenticated, service_role;
grant execute on function sciscape_private.discovery_enabled() to sciscape_operator;

create trigger discovery_order_admission after insert or update of accepted_at on sciscape_private.publications
  for each row execute function sciscape_private.sync_discovery_order();
create trigger discovery_order_rating after insert on sciscape_private.rating_events
  for each row when (new.rubric = 'discovery/0.1' and new.model = 'gpt-6.2-sol'
                     and new.key_x = 'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY')
  execute function sciscape_private.sync_discovery_order();

create view sciscape_private.discovery_scores as
  select publication_id, score from sciscape_private.discovery_order
   where revision > 0 and (select sciscape_private.discovery_enabled());
revoke all on sciscape_private.discovery_scores from public, anon, authenticated, service_role;
grant select on sciscape_private.discovery_scores to sciscape_operator;
