-- Moderation: operator block history, the single visibility rule, and reports
-- (DESIGN.md "Reports and moderation").

create table sciscape_private.block_events (
  id bigint generated always as identity primary key,
  target_type text not null,
  target_value text not null,
  action text not null,
  reason text not null,
  operator text not null,
  created_at timestamptz not null default now(),
  constraint block_events_target_type check (
    target_type in ('publication', 'key', 'account', 'domain_pattern', 'source', 'source_host', 'requester')
  ),
  constraint block_events_target_value check (length(target_value) between 1 and 2048),
  constraint block_events_action check (action in ('block', 'clear')),
  constraint block_events_reason check (length(btrim(reason)) between 1 and 2000),
  constraint block_events_operator check (length(btrim(operator)) between 1 and 200)
);
comment on table sciscape_private.block_events is
  'Append-only block and clear history. The latest event per target decides whether the block is active.';
comment on column sciscape_private.block_events.target_value is
  'publication: 64-hex id; key: JWK x; account: <type>:<id>; domain_pattern: *.<domain>; source: descriptor URL; source_host: host or *.<host>; requester: CIDR.';

create index block_events_target on sciscape_private.block_events (target_type, target_value, id desc);

create function sciscape_private.block_events_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = '55000', message = 'block_events is append-only';
end
$$;

create trigger block_events_append_only
  before update or delete on sciscape_private.block_events
  for each row execute function sciscape_private.block_events_append_only();

create table sciscape_private.active_blocks_cache (
  target_type text not null,
  target_value text not null,
  event_id bigint not null,
  reason text not null,
  operator text not null,
  blocked_at timestamptz not null,
  primary key (target_type, target_value)
);
comment on table sciscape_private.active_blocks_cache is
  'Derived current active blocks from block_events. Rebuilt after restore by refresh_active_blocks().';

create function sciscape_private.refresh_active_blocks()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from sciscape_private.active_blocks_cache;
  insert into sciscape_private.active_blocks_cache (target_type, target_value, event_id, reason, operator, blocked_at)
  select e.target_type, e.target_value, e.id, e.reason, e.operator, e.created_at
    from (select distinct on (b.target_type, b.target_value) b.*
            from sciscape_private.block_events b
           order by b.target_type, b.target_value, b.id desc) e
   where e.action = 'block';
end
$$;

create function sciscape_private.sync_active_blocks_cache()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE' then
    delete from sciscape_private.active_blocks_cache;
    return null;
  end if;

  with latest as materialized (
    select distinct on (b.target_type, b.target_value)
           b.target_type, b.target_value, b.id as event_id, b.action, b.reason, b.operator, b.created_at
      from new_rows b
     order by b.target_type, b.target_value, b.id desc
  ), cleared as (
    delete from sciscape_private.active_blocks_cache c
      using latest l
     where c.target_type = l.target_type
       and c.target_value = l.target_value
       and l.action = 'clear'
       and c.event_id <= l.event_id
  )
  insert into sciscape_private.active_blocks_cache as c
    (target_type, target_value, event_id, reason, operator, blocked_at)
  select l.target_type, l.target_value, l.event_id, l.reason, l.operator, l.created_at
    from latest l
   where l.action = 'block'
  on conflict (target_type, target_value) do update
     set event_id = excluded.event_id,
         reason = excluded.reason,
         operator = excluded.operator,
         blocked_at = excluded.blocked_at
   where excluded.event_id >= c.event_id;
  return null;
end
$$;

-- Runs alphabetically before citation_edges_* and other block_events triggers.
create trigger a_active_blocks_inserted after insert on sciscape_private.block_events
  referencing new table as new_rows
  for each statement execute function sciscape_private.sync_active_blocks_cache();
create trigger a_active_blocks_truncated after truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.sync_active_blocks_cache();

create view sciscape_private.active_blocks as
select event_id, target_type, target_value, reason, operator, blocked_at
  from sciscape_private.active_blocks_cache;

-- Keys blocked directly, through any retained verified association with a
-- blocked account, or through a matching domain pattern. Claim expiry, claim
-- removal, and revocation do not clear these blocks.
create view sciscape_private.blocked_signing_keys as
select b.target_value as key_x
  from sciscape_private.active_blocks b
 where b.target_type = 'key'
union
select c.key_x
  from sciscape_private.account_claims c
  join sciscape_private.active_blocks b
    on b.target_type = 'account' and b.target_value = c.account_type || ':' || c.account_id
union
select c.key_x
  from sciscape_private.account_claims c
  join sciscape_private.active_blocks b
    on b.target_type = 'domain_pattern'
   and c.account_type = 'domain'
   and right(c.account_id, length(b.target_value) - 1) = substr(b.target_value, 2);

-- THE visibility rule. Every public read path (catalog views, pages, source
-- lookup, prefix lookup, citation previews, reader access, sitemaps) uses it.
create view sciscape_private.publication_visibility as
select p.id,
       p.key_x,
       p.accepted_at,
       case
         when exists (select 1 from sciscape_private.active_blocks b
                       where b.target_type = 'publication' and b.target_value = p.id) then 'publication'
         when exists (select 1 from sciscape_private.blocked_signing_keys k where k.key_x = p.key_x) then 'key'
       end as blocked_by
  from sciscape_private.publications p;

-- Exactly the rows of publication_visibility with blocked_by null (all
-- compared columns are NOT NULL, so NOT IN equals NOT EXISTS). Each block set
-- is hashed once per query, and the planner estimates nearly every row
-- visible. The CASE form was estimated at 0.5% of rows, and anti-joins could
-- be planned as a nested loop over every block for every publication.
create view sciscape_private.visible_publications as
select p.id, p.key_x, p.accepted_at
  from sciscape_private.publications p
 where p.id not in (select b.target_value from sciscape_private.active_blocks b where b.target_type = 'publication')
   and p.key_x not in (select k.key_x from sciscape_private.blocked_signing_keys k);

create view sciscape_private.visible_catalog as
select v.id, v.key_x, v.accepted_at
  from sciscape_private.visible_publications v
 where v.accepted_at is not null;

-- Locations that public lookup may return: not blocked, not known missing/invalid.
create view sciscape_private.permitted_locations as
select l.*
  from sciscape_private.locations l
 where l.status in ('ok', 'unreachable')
   and not exists (
     select 1 from sciscape_private.active_blocks b
      where (b.target_type = 'source' and b.target_value = l.descriptor)
         or (b.target_type = 'source_host'
             and (b.target_value = l.host
                  or (left(b.target_value, 2) = '*.' and right(l.host, length(b.target_value) - 1) = substr(b.target_value, 2)))));

-- Helpers over the same views, for the submission flow.
create function sciscape_private.publication_id_blocked(p_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from sciscape_private.active_blocks b
                  where b.target_type = 'publication' and b.target_value = p_id)
$$;

create function sciscape_private.key_blocked(p_key_x text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from sciscape_private.blocked_signing_keys k where k.key_x = p_key_x)
$$;

create function sciscape_private.account_blocked(p_type text, p_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from sciscape_private.active_blocks b
     where (b.target_type = 'account' and b.target_value = p_type || ':' || p_id)
        or (b.target_type = 'domain_pattern' and p_type = 'domain'
            and right(p_id, length(b.target_value) - 1) = substr(b.target_value, 2)))
$$;

create function sciscape_private.source_blocked(p_descriptor text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with h as (select lower(substring(p_descriptor from '^https://([^/:?#]+)')) as host)
  select exists (
    select 1 from sciscape_private.active_blocks b, h
     where (b.target_type = 'source' and b.target_value = p_descriptor)
        or (b.target_type = 'source_host'
            and (b.target_value = h.host
                 or (left(b.target_value, 2) = '*.' and right(h.host, length(b.target_value) - 1) = substr(b.target_value, 2)))))
$$;

create function sciscape_private.requester_blocked(p_ip inet)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from sciscape_private.active_blocks b
                  where b.target_type = 'requester' and b.target_value::cidr >>= p_ip)
$$;

-- Contract: submission step 1/3 pre-checks before any network verification.
-- Every argument is optional; supply what is known at the call site.
create function sciscape_private.check_request_blocks(
  p_id text default null,
  p_requester_ip inet default null,
  p_descriptors text[] default '{}',
  p_account jsonb default null,
  p_key_x text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_allowed text[];
begin
  if p_requester_ip is not null and sciscape_private.requester_blocked(p_requester_ip) then
    return sciscape_private.api_error(403, 'policy_refused', 'Requests from this address are blocked', false, 'requester_blocked');
  end if;
  if p_id is not null and sciscape_private.publication_id_blocked(p_id) then
    return sciscape_private.api_error(403, 'policy_refused', 'Publication is blocked', false, 'publication_blocked');
  end if;
  if p_account is not null and sciscape_private.account_blocked(p_account ->> 'type', p_account ->> 'id') then
    return sciscape_private.api_error(403, 'policy_refused', 'Account is blocked', false, 'account_blocked');
  end if;
  if p_key_x is not null and sciscape_private.key_blocked(p_key_x) then
    return sciscape_private.api_error(403, 'policy_refused', 'Signing key is blocked', false, 'key_blocked');
  end if;
  select coalesce(array_agg(d order by o), '{}') into v_allowed
    from unnest(coalesce(p_descriptors, '{}')) with ordinality as u(d, o)
   where not sciscape_private.source_blocked(d);
  if cardinality(coalesce(p_descriptors, '{}')) > 0 and cardinality(v_allowed) = 0 then
    return sciscape_private.api_error(403, 'policy_refused', 'Submitted locations are blocked', false, 'source_blocked');
  end if;
  return jsonb_build_object('ok', true, 'allowed_descriptors', to_jsonb(v_allowed));
end
$$;

-- Normalize and validate an operator block target.
create function sciscape_private.normalize_block_target(p_type text, p_value text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := btrim(p_value);
  v_type text;
  v_id text;
begin
  case p_type
    when 'publication' then
      v := lower(v);
      if v !~ '^[0-9a-f]{64}$' then raise exception using errcode = '22023', message = 'invalid publication id'; end if;
    when 'key' then
      if v !~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$' then raise exception using errcode = '22023', message = 'invalid key x'; end if;
    when 'account' then
      v_type := split_part(v, ':', 1);
      v_id := substr(v, length(v_type) + 2);
      if v_type !~ '^[a-z][a-z0-9-]{0,31}$' or v_id = '' or position(':' in v) = 0 then
        raise exception using errcode = '22023', message = 'account target must be <type>:<id>';
      end if;
      if v_type in ('domain', 'github') then v_id := lower(v_id); end if;
      if v_type = 'domain' and not sciscape_private.is_domain_identifier(v_id) then
        raise exception using errcode = '22023', message = 'invalid domain identifier';
      end if;
      v := v_type || ':' || v_id;
    when 'domain_pattern' then
      v := lower(v);
      if left(v, 2) <> '*.' or not sciscape_private.is_domain_identifier(substr(v, 3)) then
        raise exception using errcode = '22023', message = 'domain pattern must be *.<domain>';
      end if;
    when 'source' then
      if v !~ '^https://[^/?#@\s]+(/[^\s]*)?$' then raise exception using errcode = '22023', message = 'invalid descriptor URL'; end if;
    when 'source_host' then
      v := lower(v);
      if not sciscape_private.is_domain_identifier(case when left(v, 2) = '*.' then substr(v, 3) else v end) then
        raise exception using errcode = '22023', message = 'invalid source host';
      end if;
    when 'requester' then
      v := (v::cidr)::text;
    else
      raise exception using errcode = '22023', message = 'unknown block target type';
  end case;
  return v;
end
$$;

-- Operator contract: create or clear a block. Records only state changes.
create function sciscape_private.set_block(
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

create function sciscape_private.block(p_target_type text, p_target_value text, p_reason text, p_operator text default session_user)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select sciscape_private.set_block('block', p_target_type, p_target_value, p_reason, p_operator)
$$;

create function sciscape_private.clear_block(p_target_type text, p_target_value text, p_reason text, p_operator text default session_user)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select sciscape_private.set_block('clear', p_target_type, p_target_value, p_reason, p_operator)
$$;

create table sciscape_private.reports (
  id uuid primary key default gen_random_uuid(),
  publication_id text collate "C" not null references sciscape_private.publications (id),
  kind text not null,
  descriptor text,
  reason text not null,
  review_state text not null default 'open',
  decision text,
  operator text,
  report_count integer not null default 1,
  created_at timestamptz not null default now(),
  last_reported_at timestamptz not null default now(),
  reviewed_at timestamptz,
  constraint reports_location foreign key (publication_id, descriptor)
    references sciscape_private.locations (publication_id, descriptor),
  constraint reports_kind check (kind in ('mirror_failure', 'content')),
  constraint reports_descriptor check ((kind = 'mirror_failure') = (descriptor is not null)),
  constraint reports_reason check (
    length(btrim(reason)) between 1 and 2000
    and (kind <> 'mirror_failure' or reason ~ '^[a-z][a-z0-9_]{0,63}$')
  ),
  constraint reports_review_state check (review_state in ('open', 'reviewing', 'resolved', 'dismissed')),
  constraint reports_decision check (decision is null or length(decision) <= 2000)
);
comment on table sciscape_private.reports is
  'Mirror-failure and content reports. Identical open reports are combined (report_count).';

create unique index reports_open_dedup on sciscape_private.reports
  (publication_id, kind, coalesce(descriptor, ''), reason)
  where review_state in ('open', 'reviewing');

-- Contract: durably record a report (POST /api/submit/report). The caller
-- applies rate limits first (rate_limit_take). Returns 202 with report_id.
create function sciscape_private.record_report(
  p_id text,
  p_kind text,
  p_descriptor text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row record;
begin
  if p_kind not in ('mirror_failure', 'content') then
    raise exception using errcode = '22023', message = 'invalid report kind';
  end if;
  if not exists (select 1 from sciscape_private.publications p where p.id = p_id) then
    return sciscape_private.api_error(404, 'not_found', 'Publication is not registered', false);
  end if;
  if p_kind = 'mirror_failure' and not exists (
       select 1 from sciscape_private.locations l where l.publication_id = p_id and l.descriptor = p_descriptor) then
    return sciscape_private.api_error(404, 'not_found', 'Descriptor is not registered for this publication', false);
  end if;
  if p_kind = 'content' and p_descriptor is not null then
    raise exception using errcode = '22023', message = 'content reports take no descriptor';
  end if;

  insert into sciscape_private.reports as r (publication_id, kind, descriptor, reason)
  values (p_id, p_kind, p_descriptor, btrim(p_reason))
  on conflict (publication_id, kind, coalesce(descriptor, ''), reason) where review_state in ('open', 'reviewing')
  do update set report_count = r.report_count + 1, last_reported_at = now()
  returning r.id, (r.xmax = 0) as created into v_row;

  if p_kind = 'mirror_failure' then
    update sciscape_private.locations l
       set browser_report_at = now(), browser_report_reason = btrim(p_reason)
     where l.publication_id = p_id and l.descriptor = p_descriptor;
    -- A report alone never disables a mirror; it schedules a server recheck.
    perform sciscape_private.enqueue_job('source_recheck', 'source_recheck:' || p_id || ':' || p_descriptor,
      jsonb_build_object('publication_id', p_id, 'descriptor', p_descriptor), true);
  end if;

  return jsonb_build_object('ok', true, 'http_status', 202, 'report_id', v_row.id, 'combined', not v_row.created);
end
$$;

-- Operator contract: update a report's review state.
create function sciscape_private.review_report(
  p_report_id uuid,
  p_review_state text,
  p_decision text default null,
  p_operator text default session_user
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  update sciscape_private.reports r
     set review_state = p_review_state,
         decision = coalesce(p_decision, r.decision),
         operator = p_operator,
         reviewed_at = now()
   where r.id = p_report_id;
  if not found then
    return sciscape_private.api_error(404, 'not_found', 'Report not found', false);
  end if;
  return jsonb_build_object('ok', true, 'report_id', p_report_id, 'review_state', p_review_state);
end
$$;
