set local lock_timeout = '3s';

-- Acknowledged changes for the rebuildable Cloudflare catalog search index.
-- The producer and publication commit together. A consumer acknowledges only
-- the revision it applied, so a late commit cannot be skipped by a watermark.
create sequence sciscape_private.search_index_revision;
create table sciscape_private.search_index_pending (
  publication_id text collate "C" primary key,
  revision bigint not null default nextval('sciscape_private.search_index_revision')
);
alter table sciscape_private.search_index_pending enable row level security;
create policy operator_read on sciscape_private.search_index_pending for select to sciscape_operator using (true);

create function sciscape_private.queue_search_index_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_id text;
begin
  if tg_table_name = 'block_events' then
    v_id := new.target_value;
  elsif tg_op = 'DELETE' then
    if old.accepted_at is not null then v_id := old.id; end if;
  elsif new.accepted_at is not null then
    if tg_op = 'INSERT' or old.accepted_at is distinct from new.accepted_at
       or old.metadata is distinct from new.metadata then v_id := new.id; end if;
  end if;
  if v_id is not null then
    insert into sciscape_private.search_index_pending (publication_id) values (v_id)
      on conflict (publication_id) do update set revision = excluded.revision;
  end if;
  return null;
end
$$;

create trigger search_index_publication_changed
  after insert or update of accepted_at, metadata or delete on sciscape_private.publications
  for each row execute function sciscape_private.queue_search_index_change();

create trigger search_index_publication_moderated
  after insert on sciscape_private.block_events
  for each row when (new.target_type = 'publication')
  execute function sciscape_private.queue_search_index_change();

-- Append-only policy events can commit out of sequence. Counting them lets the
-- sync notice any newly committed broad moderation event and sweep early.
create function sciscape_private.search_index_policy_version()
returns text
language sql stable security definer set search_path = ''
as $$
  select count(*)::text from sciscape_private.block_events
    where target_type in ('key', 'account', 'domain_pattern')
$$;

create function sciscape_private.search_index_batch(p_after text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with candidates as materialized (
    (select q.publication_id as id, q.revision
       from sciscape_private.search_index_pending q
      where p_after is null
      order by q.publication_id limit 150)
    union all
    (select p.id, null::bigint
       from sciscape_private.publications p
      where p_after is not null and p.id > p_after and p.accepted_at is not null
      order by p.id limit 150)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'revision', c.revision::text, 'document', d.doc)
                             order by c.id), '[]'::jsonb)
    from candidates c
    left join lateral (
      select jsonb_build_object(
        'title', p.metadata ->> 'title', 'abstract', p.metadata ->> 'abstract',
        'key_x', p.key_x, 'accepted_at', to_char(p.accepted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'keywords', coalesce(p.metadata -> 'keywords', '[]'::jsonb),
        'tags', to_jsonb(sciscape_private.keyword_tags(p.metadata -> 'keywords')),
        'categories', coalesce(p.metadata -> 'categories', '[]'::jsonb),
        'papers_only', not (
          sciscape_private.is_campaign_categories(p.metadata -> 'categories')
          or sciscape_private.is_workflow_categories(p.metadata -> 'categories')
          or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
          or sciscape_private.is_landscape_submission_categories(p.metadata -> 'categories')
        ),
        'domains', coalesce((
          select jsonb_agg(distinct account.account_id order by account.account_id)
            from sciscape_private.admission_claims a join sciscape_private.account_claims account on account.id = a.claim_id
           where a.publication_id = p.id and account.account_type = 'domain'
        ), '[]'::jsonb)
      ) as doc
      from sciscape_private.publications p
      join sciscape_private.visible_catalog v on v.id = p.id
      where p.id = c.id
      offset 0
    ) d on true
$$;

create function sciscape_private.ack_search_index_batch(p_entries jsonb)
returns boolean
language sql security definer set search_path = ''
as $$
  with removed as (
    delete from sciscape_private.search_index_pending q
      using jsonb_to_recordset(p_entries) as a(id text, revision text)
      where q.publication_id = a.id and q.revision = a.revision::bigint
  )
  select true
$$;

revoke all on table sciscape_private.search_index_pending from public, anon, authenticated, service_role;
revoke all on sequence sciscape_private.search_index_revision from public, anon, authenticated, service_role;
revoke all on function sciscape_private.queue_search_index_change(), sciscape_private.search_index_batch(text),
  sciscape_private.ack_search_index_batch(jsonb), sciscape_private.search_index_policy_version() from public, anon, authenticated, service_role;
grant execute on function sciscape_private.search_index_batch(text), sciscape_private.ack_search_index_batch(jsonb),
  sciscape_private.search_index_policy_version() to service_role;
grant select on sciscape_private.search_index_pending to sciscape_operator;
