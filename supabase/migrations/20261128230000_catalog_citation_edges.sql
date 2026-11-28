-- Serve the catalog's citation columns from derived public citation edges.
-- Filtered catalog scans computed citation counts, with a visibility check per
-- citation, for every catalog entry before the security-barrier filter ran,
-- and timed out when selecting or ordering by campaign_activity_at or
-- citing_papers. visible_publications is rewritten so pages can read the
-- accepted_at index. Column names, types, and meanings are unchanged.

-- Exactly the rows of publication_visibility with blocked_by null (all
-- compared columns are NOT NULL, so NOT IN equals NOT EXISTS). Each block set
-- is hashed once per query, and the planner estimates nearly every row
-- visible. The CASE form was estimated at 0.5% of rows, and anti-joins could
-- be planned as a nested loop over every block for every publication.
create or replace view sciscape_private.visible_publications as
select p.id, p.key_x, p.accepted_at
  from sciscape_private.publications p
 where p.id not in (select b.target_value from sciscape_private.active_blocks b where b.target_type = 'publication')
   and p.key_x not in (select k.key_x from sciscape_private.blocked_signing_keys k);

-- Derived public citation edges: one row per distinct (target, source) pair
-- whose source is a public catalog entry. The catalog view's citation columns
-- read this table instead of re-checking source visibility per citation per
-- row, which made a filtered catalog scan cost one visibility check per
-- citation of every catalog entry and hit the API statement timeout.
--
-- Exact, not periodic: statement triggers on every input of the visibility
-- rule (publications, citations, revocations, account claims, block events)
-- refresh the affected targets in the writing transaction. Rebuilt after
-- restore with refresh_citation_edges(null).
create table sciscape_private.citation_edges (
  target_id text collate "C" not null,
  source_id text collate "C" not null,
  source_accepted_at timestamptz not null,
  -- Source has no campaign, campaign-charter, or workflow category.
  source_is_paper boolean not null,
  -- Target is a public catalog entry with a campaign or charter category and no known key revocation.
  parent_campaign boolean not null,
  primary key (target_id, source_id)
);
comment on table sciscape_private.citation_edges is
  'Derived: distinct citing pairs whose source is in visible_catalog, kept exact by triggers. Rebuilt after restore by refresh_citation_edges(null).';

create index citation_edges_target_time on sciscape_private.citation_edges (target_id, source_accepted_at);
create index citation_edges_target_papers on sciscape_private.citation_edges (target_id, source_accepted_at) where source_is_paper;
create index citation_edges_campaign_parents on sciscape_private.citation_edges (source_id) where parent_campaign;

-- Recompute every edge of the given target publication IDs; null rebuilds all.
-- Writes only differences, so rebuilding after a block touches the rows whose
-- visibility changed. The transaction lock serializes refreshes, and each
-- statement below starts after it is granted, so it sees every committed
-- change made by an earlier refreshing transaction; later writers refresh
-- again after this commits.
create function sciscape_private.refresh_citation_edges(p_targets text[])
returns void
language plpgsql
security definer
set search_path = ''
-- Plan for the actual target count: one admission or the whole catalog.
set plan_cache_mode = force_custom_plan
as $$
declare
  v_targets text[] := p_targets;
begin
  if v_targets is not null and cardinality(v_targets) = 0 then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('sciscape:citation_edges', 0));
  if v_targets is null then
    select coalesce(array_agg(t), '{}') into v_targets
      from (select substr(c.target_key, 12) as t from sciscape_private.citations c where c.target_key like 'sci:sha256:%'
            union
            select e.target_id from sciscape_private.citation_edges e) a;
  end if;
  with targets as materialized (
    select distinct t as id from unnest(v_targets) t
  ), campaign_parents as materialized (
    select t.id
      from targets t
      join sciscape_private.visible_catalog tv on tv.id = t.id
      join sciscape_private.publications tp on tp.id = t.id
     where not exists (select 1 from sciscape_private.revocations r where r.key_x = tv.key_x)
       and (tp.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
         or tp.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
  ), cited as (
    select distinct t.id as target_id, c.source_id
      from targets t
      join sciscape_private.citations c on c.target_key = 'sci:sha256:' || t.id
  ), fresh as materialized (
    select d.target_id, d.source_id, v.accepted_at as source_accepted_at,
           not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb)
             and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
             and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb)
             as source_is_paper,
           d.target_id in (select cp.id from campaign_parents cp) as parent_campaign
      from cited d
      join sciscape_private.visible_catalog v on v.id = d.source_id
      join sciscape_private.publications src on src.id = d.source_id
  ), removed as (
    delete from sciscape_private.citation_edges e
     using targets t
     where e.target_id = t.id
       and not exists (select 1 from fresh f where f.target_id = e.target_id and f.source_id = e.source_id)
  )
  insert into sciscape_private.citation_edges as e (target_id, source_id, source_accepted_at, source_is_paper, parent_campaign)
  select f.target_id, f.source_id, f.source_accepted_at, f.source_is_paper, f.parent_campaign
    from fresh f
   where not exists (select 1 from sciscape_private.citation_edges o
                      where o.target_id = f.target_id and o.source_id = f.source_id
                        and o.source_accepted_at = f.source_accepted_at and o.source_is_paper = f.source_is_paper
                        and o.parent_campaign = f.parent_campaign)
  on conflict (target_id, source_id) do update
     set source_accepted_at = excluded.source_accepted_at,
         source_is_paper = excluded.source_is_paper,
         parent_campaign = excluded.parent_campaign
   where (e.source_accepted_at, e.source_is_paper, e.parent_campaign)
         is distinct from (excluded.source_accepted_at, excluded.source_is_paper, excluded.parent_campaign);
end
$$;

-- Targets whose edges depend on these publications: each one as a target
-- (its own visibility, revocation, and categories) and everything it cites
-- (its visibility and categories as a source).
create function sciscape_private.citation_edge_targets(p_publications text[])
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct t), '{}')
    from (select unnest(p_publications) as t
          union all
          select substr(c.target_key, 12)
            from sciscape_private.citations c
           where c.source_id = any(p_publications) and c.target_key like 'sci:sha256:%') a
   where t is not null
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
    perform sciscape_private.refresh_citation_edges(sciscape_private.citation_edge_targets(v_ids));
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
  v_targets text[];
begin
  if tg_op = 'INSERT' then
    select array_agg(distinct substr(n.target_key, 12)) into v_targets
      from new_rows n where n.target_key like 'sci:sha256:%';
  elsif tg_op = 'DELETE' then
    select array_agg(distinct substr(o.target_key, 12)) into v_targets
      from old_rows o where o.target_key like 'sci:sha256:%';
  else
    select array_agg(distinct substr(r.target_key, 12)) into v_targets
      from (select target_key from new_rows union all select target_key from old_rows) r
     where r.target_key like 'sci:sha256:%';
  end if;
  if v_targets is not null then
    perform sciscape_private.refresh_citation_edges(v_targets);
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

-- A revocation changes only whether the key's publications are campaign parents.
create function sciscape_private.citation_edges_revocations_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids text[];
begin
  if tg_op = 'INSERT' then
    select array_agg(p.id) into v_ids from sciscape_private.publications p
     where p.key_x in (select n.key_x from new_rows n) and p.accepted_at is not null;
  else
    select array_agg(p.id) into v_ids from sciscape_private.publications p
     where p.key_x in (select o.key_x from old_rows o) and p.accepted_at is not null;
  end if;
  if v_ids is not null then
    perform sciscape_private.refresh_citation_edges(v_ids);
  end if;
  return null;
end
$$;

create trigger citation_edges_inserted after insert on sciscape_private.revocations
  referencing new table as new_rows
  for each statement execute function sciscape_private.citation_edges_revocations_changed();
create trigger citation_edges_deleted after delete on sciscape_private.revocations
  referencing old table as old_rows
  for each statement execute function sciscape_private.citation_edges_revocations_changed();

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
    perform sciscape_private.refresh_citation_edges(sciscape_private.citation_edge_targets(v_ids));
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

-- Any block or clear can change visibility through keys, accounts, or domain
-- patterns. These are rare operator actions, so rebuild everything.
create function sciscape_private.citation_edges_blocks_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform sciscape_private.refresh_citation_edges(null);
  return null;
end
$$;

create trigger citation_edges_changed after insert or truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.citation_edges_blocks_changed();

-- Deterministic backfill from existing records (one grouped pass).
select sciscape_private.refresh_citation_edges(null);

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
       -- Citation columns are scalar subqueries over citation_edges, so a query
       -- pays only for the ones it selects, filters, or orders by.
       (select count(*) from sciscape_private.citation_edges e where e.target_id = p.id) as citing_publications,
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
       coalesce(vc.upvotes, 0) as upvotes,
       coalesce(vc.downvotes, 0) as downvotes,
       coalesce(vc.vote_score, 0) as vote_score,
       (select count(*) from sciscape_private.citation_edges e
         where e.target_id = p.id and e.source_is_paper) as citing_papers,
       exists (select 1 from sciscape_private.citation_edges e
                where e.source_id = p.id and e.parent_campaign) as has_campaign_parent,
       greatest(p.accepted_at, (select max(e.source_accepted_at) from sciscape_private.citation_edges e
                                 where e.target_id = p.id and e.source_is_paper)) as campaign_activity_at
  from sciscape_private.publications p
  join sciscape_private.visible_catalog v on v.id = p.id
  join sciscape_private.signing_keys k on k.x = p.key_x
  left join sciscape_private.vote_counts vc on vc.publication_id = p.id;

revoke all on table sciscape_private.citation_edges from public, anon, authenticated, service_role;
revoke all on function
  sciscape_private.refresh_citation_edges(text[]),
  sciscape_private.citation_edge_targets(text[]),
  sciscape_private.citation_edges_publications_changed(),
  sciscape_private.citation_edges_citations_changed(),
  sciscape_private.citation_edges_revocations_changed(),
  sciscape_private.citation_edges_claims_changed(),
  sciscape_private.citation_edges_blocks_changed()
from public, anon, authenticated, service_role;
grant select on sciscape_private.citation_edges to sciscape_operator;

alter table sciscape_private.citation_edges enable row level security;
create policy operator_read on sciscape_private.citation_edges for select to sciscape_operator using (true);

notify pgrst, 'reload schema';
