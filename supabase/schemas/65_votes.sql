-- Signed opinions and retained admission evidence. Accounts are policy, not signed vote fields.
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
  select coalesce(jsonb_agg(jsonb_build_object('type', a.account_type, 'id', a.account_id) order by a.account_type, a.account_id), '[]'::jsonb)
    from (select distinct c.account_type, c.account_id
            from sciscape_private.current_votes v
            join sciscape_private.vote_claims vc on vc.vote_id = v.vote_id
            join sciscape_private.account_claims c on c.id = vc.claim_id
           where v.publication_id = p_publication_id and v.key_x = p_key_x
             and c.key_x = p_key_x and c.account_type in ('domain', 'github', 'huggingface')) a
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
    return sciscape_private.api_error(422, 'no_qualifying_association', 'A current qualifying account claim is required', false);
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
      where c.id = any(p_claim_ids) and c.key_x = v_x
        and (c.account_type = 'domain' or (c.account_type in ('github', 'huggingface') and c.provider_checked_at is not null))
        and c.expires_at > clock_timestamp() and c.invalidated_at is null;
    if v_claims is null and v_current.id is distinct from v_id then
      return sciscape_private.api_error(422, 'no_qualifying_association', 'A current qualifying account claim is required', false);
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

-- Renewals do not multiply a key's opinion. Exclude author accounts by both type and ID.
create view sciscape_private.eligible_vote_accounts as
select distinct v.publication_id, v.id as vote_id, v.key_x, c.account_type, c.account_id, v.value
  from sciscape_private.visible_votes v
  join sciscape_private.vote_claims vc on vc.vote_id = v.id
  join sciscape_private.account_claims c on c.id = vc.claim_id
  join sciscape_private.publications p on p.id = v.publication_id
 where v.value <> 0 and not v.revoked and c.invalidated_at is null and v.key_x <> p.key_x
   and not exists (
     select 1 from sciscape_private.account_claims author
      where author.key_x = p.key_x and author.account_type = c.account_type and author.account_id = c.account_id
   );

create view sciscape_private.account_votes as
select publication_id, account_type, account_id, sign(sum(value))::integer as value
  from sciscape_private.eligible_vote_accounts group by publication_id, account_type, account_id;

create view sciscape_private.domain_votes as
select publication_id, account_id as domain, value from sciscape_private.account_votes where account_type = 'domain';

create view sciscape_private.vote_counts as
select publication_id, count(*) filter (where value = 1) as upvotes,
       count(*) filter (where value = -1) as downvotes, sum(value)::bigint as vote_score
  from sciscape_private.account_votes group by publication_id;

create view sciscape_catalog_v1.votes with (security_barrier = true) as
select v.id, v.publication_id, v.key_x, v.revision, v.value, v.accepted_at, v.revoked,
       convert_from(v.record, 'UTF8')::jsonb ->> 'reason' as reason,
       convert_from(v.record, 'UTF8')::jsonb ->> 'review' as review,
       replace(encode(v.record, 'base64'), E'\n', '') as record_base64,
       replace(encode(v.signature, 'base64'), E'\n', '') as signature_base64,
       coalesce((select jsonb_agg(d.account_id order by d.account_id)
         from sciscape_private.eligible_vote_accounts d where d.vote_id = v.id and d.account_type = 'domain'), '[]'::jsonb) as eligible_domains,
       coalesce((select jsonb_agg(jsonb_build_object('account', jsonb_build_object('type', n.account_type, 'id', n.account_id),
                                                     'name', n.record ->> 'name') order by n.account_type, n.account_id)
                   from (select distinct on (c.account_type, c.account_id) c.account_type, c.account_id, convert_from(c.claim, 'UTF8')::jsonb as record
                           from sciscape_private.vote_claims vc
                           join sciscape_private.account_claims c on c.id = vc.claim_id
                          where vc.vote_id = v.id and c.invalidated_at is null
                            and exists (select 1 from sciscape_private.eligible_vote_accounts d
                                         where d.vote_id = v.id and d.account_type = c.account_type and d.account_id = c.account_id)
                          order by c.account_type, c.account_id, c.checked_at desc, c.id desc) n
                  where n.record ->> 'name' is not null), '[]'::jsonb) as publisher_names,
       coalesce((select jsonb_agg(jsonb_build_object('type', a.account_type, 'id', a.account_id)
                                  order by a.account_type, a.account_id)
                   from sciscape_private.eligible_vote_accounts a where a.vote_id = v.id), '[]'::jsonb) as eligible_accounts
  from sciscape_private.visible_votes v;

create view sciscape_catalog_v1.domain_votes with (security_barrier = true) as
select * from sciscape_private.domain_votes;

create view sciscape_catalog_v1.account_votes with (security_barrier = true) as
select * from sciscape_private.account_votes;
