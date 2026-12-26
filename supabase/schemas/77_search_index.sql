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
  if tg_table_name = 'rating_events' then
    v_id := new.publication_id;
  elsif tg_table_name = 'block_events' then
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

create trigger search_index_discovery_changed
  after insert on sciscape_private.rating_events
  for each row when (new.rubric = 'discovery/0.1' and new.model = 'gpt-6.2-sol'
                     and new.key_x = 'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY')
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

create function sciscape_private.search_index_batch(p_after text, p_edge boolean)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with candidates as materialized (
    (select q.publication_id as id, q.revision
       from sciscape_private.search_index_pending q
      where p_after is null
      order by q.publication_id limit (case when p_edge then 75 else 150 end))
    union all
    (select p.id, null::bigint
       from sciscape_private.publications p
      where p_after is not null and p.id > p_after and p.accepted_at is not null
      order by p.id limit (case when p_edge then 75 else 150 end))
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'revision', c.revision::text, 'document', d.doc)
                             order by c.id), '[]'::jsonb)
    from candidates c
    left join lateral (
      select jsonb_build_object(
        'key_x', p.key_x, 'accepted_at', to_char(p.accepted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'tags', to_jsonb(sciscape_private.keyword_tags(p.metadata -> 'keywords')),
        'papers_only', not (
          sciscape_private.is_campaign_categories(p.metadata -> 'categories')
          or sciscape_private.is_workflow_categories(p.metadata -> 'categories')
          or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
          or sciscape_private.is_landscape_submission_categories(p.metadata -> 'categories')
          or sciscape_private.is_campaign_update_categories(p.metadata -> 'categories')
        )
      ) || case when p_edge then jsonb_build_object(
        'card', card.card,
        'cited', card.cited, 'rated', card.rated,
        'discovery_score', coalesce((select score from sciscape_private.discovery_scores where publication_id = p.id), -1),
        'is_campaign', sciscape_private.is_campaign_categories(p.metadata -> 'categories'),
        'targets', coalesce((
          select jsonb_agg(e.target_id order by e.target_id)
          from sciscape_private.citation_edges e
          join sciscape_private.publications target on target.id = e.target_id
          where e.source_id = p.id and not e.source_is_campaign
            and sciscape_private.is_campaign_categories(target.metadata -> 'categories')
        ), '[]'::jsonb),
        'subjects', coalesce((
          select jsonb_agg(jsonb_build_object('field', m.field_slug, 'scheme', m.scheme, 'code', m.code)
                           order by m.field_slug, m.scheme, m.code)
          from sciscape_private.campaign_subject_matches(p.metadata -> 'categories') m
        ), '[]'::jsonb)
      ) else jsonb_build_object(
        'title', p.metadata ->> 'title', 'abstract', p.metadata ->> 'abstract',
        'keywords', coalesce(p.metadata -> 'keywords', '[]'::jsonb),
        'categories', coalesce(p.metadata -> 'categories', '[]'::jsonb),
        'domains', coalesce((
          select jsonb_agg(distinct account.account_id order by account.account_id)
            from sciscape_private.admission_claims a join sciscape_private.account_claims account on account.id = a.claim_id
           where a.publication_id = p.id and account.account_type = 'domain'
        ), '[]'::jsonb)
      ) end as doc
      from sciscape_private.publications p
      join sciscape_private.visible_catalog v on v.id = p.id
      left join lateral (
        select jsonb_build_object(
          'id', d.id, 'public_key', d.public_key, 'title', d.title, 'abstract', d.abstract,
          'categories', d.categories, 'keywords', d.keywords, 'display', d.display, 'accepted_at', d.accepted_at,
          'proven_at', d.proven_at, 'admission_accounts', d.admission_accounts, 'current_accounts', d.current_accounts,
          'publisher_names', d.publisher_names, 'revoked', d.revoked, 'descriptors', d.descriptors,
          'citing_publications', d.citing_publications, 'upvotes', d.upvotes, 'downvotes', d.downvotes
        ) as card, d.citing_publications as cited, d.vote_score as rated
        from sciscape_catalog_v1.publications d where p_edge and d.id = p.id offset 0
      ) card on true
      where p.id = c.id
      offset 0
    ) d on true
$$;

create function sciscape_private.search_index_batch(p_after text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select sciscape_private.search_index_batch(p_after, false)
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

-- The timestamp and the block rules share the same PostgreSQL statement snapshot.
-- D1 serves a cached card only while this independently synced policy is fresh.
create function sciscape_private.search_index_moderation()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'observed_at', floor(extract(epoch from statement_timestamp()) * 1000)::bigint,
    'rules', coalesce((
      select jsonb_agg(jsonb_build_array(kind, value) order by kind, value)
      from (
        select b.target_type as kind, b.target_value as value
        from sciscape_private.active_blocks b
        where b.target_type in ('publication', 'source', 'source_host')
        union all
        select 'key', k.key_x from sciscape_private.blocked_signing_keys k
        union all
        select 'revoked', r.key_x from sciscape_private.revocations r
      ) rules
    ), '[]'::jsonb)
  )
$$;

-- This graph is much smaller than the publication catalog. The Worker can
-- resolve each requested branch from the graph without querying PostgreSQL.
create function sciscape_private.search_index_graph()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'contributors', sciscape_worker_v1.catalog_contributors(),
    'totals', (select jsonb_build_object('publications', t.publications, 'citations', t.citations)
      from sciscape_catalog_v1.totals t limit 1),
    'activity', sciscape_worker_v1.campaign_field_activity(5),
    'max_charters', greatest(1, coalesce((sciscape_private.setting('campaign_scope') ->> 'max_charters')::integer, 500)),
    'campaigns', coalesce((
      select jsonb_agg(jsonb_build_array(c.id, c.canonical_id, c.key_x, c.metadata ->> 'title') order by c.id)
      from sciscape_private.campaign_canonical c
    ), '[]'::jsonb),
    'children', coalesce((
      select jsonb_agg(jsonb_build_array(p.parent_id, p.child_id) order by p.parent_id, p.child_id)
      from sciscape_private.effective_campaign_parents p
    ), '[]'::jsonb),
    'fields', coalesce((
      select jsonb_agg(jsonb_build_array(f.slug, f.name) order by f.slug)
      from sciscape_private.campaign_fields f
    ), '[]'::jsonb),
    'placements', coalesce((
      select jsonb_agg(jsonb_build_array(f.field_slug, f.campaign_id) order by f.field_slug, f.campaign_id)
      from sciscape_private.effective_campaign_fields f
    ), '[]'::jsonb)
  )
$$;

revoke all on function sciscape_private.search_index_batch(text, boolean), sciscape_private.search_index_moderation(), sciscape_private.search_index_graph()
  from public, anon, authenticated, service_role;
