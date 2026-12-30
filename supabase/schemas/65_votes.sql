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

create index current_votes_key_x on sciscape_private.current_votes (key_x, publication_id);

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

-- Accounts whose votes on their own publications count. Operators edit this list,
-- then call refresh_vote_counts(null). Each account still adds at most one point.
create table sciscape_private.author_vote_accounts (
  account_type text collate "C" not null,
  account_id text collate "C" not null,
  added_at timestamptz not null default now(),
  primary key (account_type, account_id)
);
comment on table sciscape_private.author_vote_accounts is
  'Accounts exempt from the author self-vote exclusion. Listed publicly in the voting guide.';

-- Renewals do not multiply a key's opinion. Exclude author accounts by both type and ID,
-- except votes cast through an account listed in author_vote_accounts.
create view sciscape_private.eligible_vote_accounts as
select distinct v.publication_id, v.id as vote_id, v.key_x, c.account_type, c.account_id, v.value
  from sciscape_private.visible_votes v
  join sciscape_private.vote_claims vc on vc.vote_id = v.id
  join sciscape_private.account_claims c on c.id = vc.claim_id
  join sciscape_private.publications p on p.id = v.publication_id
 where v.value <> 0 and not v.revoked and c.invalidated_at is null
   and (
     exists (
       select 1 from sciscape_private.author_vote_accounts a
        where a.account_type = c.account_type and a.account_id = c.account_id
     )
     or (v.key_x <> p.key_x and not exists (
       select 1 from sciscape_private.account_claims author
        where author.key_x = p.key_x and author.account_type = c.account_type and author.account_id = c.account_id
     ))
   );

create view sciscape_private.account_votes as
select publication_id, account_type, account_id, sign(sum(value))::integer as value
  from sciscape_private.eligible_vote_accounts group by publication_id, account_type, account_id;

create view sciscape_private.domain_votes as
select publication_id, account_id as domain, value from sciscape_private.account_votes where account_type = 'domain';

create table sciscape_private.vote_counts_cache (
  publication_id text collate "C" primary key,
  upvotes bigint not null default 0,
  downvotes bigint not null default 0,
  vote_score bigint not null default 0
);
comment on table sciscape_private.vote_counts_cache is
  'Derived per-publication vote totals from account_votes. Rebuilt after restore by refresh_vote_counts(null).';

create index vote_counts_cache_score on sciscape_private.vote_counts_cache (vote_score desc, publication_id desc);

create function sciscape_private.refresh_vote_counts(p_publications text[] default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_publications is not null and cardinality(p_publications) = 0 then
    return;
  end if;

  with fresh as materialized (
    select av.publication_id,
           count(*) filter (where av.value = 1) as upvotes,
           count(*) filter (where av.value = -1) as downvotes,
           sum(av.value)::bigint as vote_score
      from sciscape_private.account_votes av
     where p_publications is null or av.publication_id = any(p_publications)
     group by av.publication_id
  ), removed as (
    delete from sciscape_private.vote_counts_cache c
     where (p_publications is null or c.publication_id = any(p_publications))
       and not exists (select 1 from fresh f where f.publication_id = c.publication_id)
  )
  insert into sciscape_private.vote_counts_cache as c (publication_id, upvotes, downvotes, vote_score)
  select f.publication_id, f.upvotes, f.downvotes, f.vote_score
    from fresh f
  on conflict (publication_id) do update
     set upvotes = excluded.upvotes,
         downvotes = excluded.downvotes,
         vote_score = excluded.vote_score
   where (c.upvotes, c.downvotes, c.vote_score) is distinct from (excluded.upvotes, excluded.downvotes, excluded.vote_score);
end
$$;

create function sciscape_private.vote_counts_current_votes_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pubs text[];
begin
  if tg_op = 'TRUNCATE' then
    delete from sciscape_private.vote_counts_cache;
    return null;
  elsif tg_op = 'INSERT' then
    select array_agg(distinct publication_id) into v_pubs from new_rows;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct publication_id) into v_pubs from old_rows;
  else
    select array_agg(distinct publication_id) into v_pubs
      from (select publication_id from new_rows union all select publication_id from old_rows) u;
  end if;
  if v_pubs is not null then
    perform sciscape_private.refresh_vote_counts(v_pubs);
  end if;
  return null;
end
$$;

create trigger z_vote_counts_inserted after insert on sciscape_private.current_votes
  referencing new table as new_rows
  for each statement execute function sciscape_private.vote_counts_current_votes_changed();
create trigger z_vote_counts_updated after update on sciscape_private.current_votes
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.vote_counts_current_votes_changed();
create trigger z_vote_counts_deleted after delete on sciscape_private.current_votes
  referencing old table as old_rows
  for each statement execute function sciscape_private.vote_counts_current_votes_changed();
create trigger z_vote_counts_truncated after truncate on sciscape_private.current_votes
  for each statement execute function sciscape_private.vote_counts_current_votes_changed();

create function sciscape_private.vote_counts_vote_claims_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pubs text[];
begin
  if tg_op = 'TRUNCATE' then
    delete from sciscape_private.vote_counts_cache;
    return null;
  elsif tg_op = 'INSERT' then
    select array_agg(distinct ve.publication_id) into v_pubs
      from new_rows n join sciscape_private.vote_events ve on ve.id = n.vote_id;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct ve.publication_id) into v_pubs
      from old_rows o join sciscape_private.vote_events ve on ve.id = o.vote_id;
  end if;
  if v_pubs is not null then
    perform sciscape_private.refresh_vote_counts(v_pubs);
  end if;
  return null;
end
$$;

create trigger z_vote_counts_claims_inserted after insert on sciscape_private.vote_claims
  referencing new table as new_rows
  for each statement execute function sciscape_private.vote_counts_vote_claims_changed();
create trigger z_vote_counts_claims_deleted after delete on sciscape_private.vote_claims
  referencing old table as old_rows
  for each statement execute function sciscape_private.vote_counts_vote_claims_changed();
create trigger z_vote_counts_claims_truncated after truncate on sciscape_private.vote_claims
  for each statement execute function sciscape_private.vote_counts_vote_claims_changed();

create function sciscape_private.vote_counts_keys_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_keys text[];
  v_pubs text[];
begin
  if tg_op = 'TRUNCATE' then
    perform sciscape_private.refresh_vote_counts(null);
    return null;
  elsif tg_table_name = 'revocations' then
    if tg_op = 'INSERT' then
      select array_agg(distinct key_x) into v_keys from new_rows;
    elsif tg_op = 'DELETE' then
      select array_agg(distinct key_x) into v_keys from old_rows;
    else
      select array_agg(distinct key_x) into v_keys
        from (select key_x from new_rows union all select key_x from old_rows) u;
    end if;
  elsif tg_table_name = 'account_claims' then
    if tg_op = 'INSERT' then
      select array_agg(distinct key_x) into v_keys from new_rows;
    elsif tg_op = 'DELETE' then
      select array_agg(distinct key_x) into v_keys from old_rows;
    else
      select array_agg(distinct k) into v_keys
        from (
          select n.key_x as k from new_rows n join old_rows o on o.id = n.id
           where (n.key_x, n.account_type, n.account_id, n.invalidated_at)
                 is distinct from (o.key_x, o.account_type, o.account_id, o.invalidated_at)
          union all
          select o.key_x as k from new_rows n join old_rows o on o.id = n.id
           where (n.key_x, n.account_type, n.account_id, n.invalidated_at)
                 is distinct from (o.key_x, o.account_type, o.account_id, o.invalidated_at)
        ) u;
    end if;
  end if;

  if v_keys is not null then
    select array_agg(distinct pid) into v_pubs
      from (
        select cv.publication_id as pid
          from sciscape_private.current_votes cv
         where cv.key_x = any(v_keys)
        union
        select cv.publication_id as pid
          from sciscape_private.publications p
          join sciscape_private.current_votes cv on cv.publication_id = p.id
         where p.key_x = any(v_keys)
      ) affected;
    if v_pubs is not null then
      perform sciscape_private.refresh_vote_counts(v_pubs);
    end if;
  end if;
  return null;
end
$$;

create trigger z_vote_counts_revocations_inserted after insert on sciscape_private.revocations
  referencing new table as new_rows
  for each statement execute function sciscape_private.vote_counts_keys_changed();
create trigger z_vote_counts_revocations_updated after update on sciscape_private.revocations
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.vote_counts_keys_changed();
create trigger z_vote_counts_revocations_deleted after delete on sciscape_private.revocations
  referencing old table as old_rows
  for each statement execute function sciscape_private.vote_counts_keys_changed();
create trigger z_vote_counts_revocations_truncated after truncate on sciscape_private.revocations
  for each statement execute function sciscape_private.vote_counts_keys_changed();

create trigger z_vote_counts_claims_ac_inserted after insert on sciscape_private.account_claims
  referencing new table as new_rows
  for each statement execute function sciscape_private.vote_counts_keys_changed();
create trigger z_vote_counts_claims_ac_updated after update on sciscape_private.account_claims
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.vote_counts_keys_changed();
create trigger z_vote_counts_claims_ac_deleted after delete on sciscape_private.account_claims
  referencing old table as old_rows
  for each statement execute function sciscape_private.vote_counts_keys_changed();
create trigger z_vote_counts_claims_ac_truncated after truncate on sciscape_private.account_claims
  for each statement execute function sciscape_private.vote_counts_keys_changed();

create function sciscape_private.vote_counts_blocks_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE'
     or exists (select 1 from new_rows where target_type in ('publication', 'key', 'account', 'domain_pattern')) then
    perform sciscape_private.refresh_vote_counts(null);
  end if;
  return null;
end
$$;

create trigger z_vote_counts_blocks_inserted after insert on sciscape_private.block_events
  referencing new table as new_rows
  for each statement execute function sciscape_private.vote_counts_blocks_changed();
create trigger z_vote_counts_blocks_truncated after truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.vote_counts_blocks_changed();

create view sciscape_private.vote_counts as
select publication_id, upvotes, downvotes, vote_score
  from sciscape_private.vote_counts_cache;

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
