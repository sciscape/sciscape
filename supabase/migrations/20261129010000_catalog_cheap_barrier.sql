-- Serve wide catalog pages without computing every derived field for every
-- catalog entry. As one security-barrier view, sciscape_catalog_v1.publications
-- projected all requested fields for all visible entries before any
-- non-leakproof filter (categories, search_text) or ORDER BY ... LIMIT ran, so
-- select=* keyset pages and filtered searches exceeded the statement timeout.
-- The barrier moves to an internal view of cheap fields; the public view, now a
-- plain view over it, keeps every column name, type, and meaning.

-- Visible catalog rows with their cheap fields. This security barrier is what
-- keeps blocked and lookup-only publications away from caller filters: a
-- filter that is not leakproof runs only on rows this view returns.
-- Internal: no API role may read it, and the Worker does not forward it. It
-- lives in sciscape_catalog_v1 only because PostgREST traces view columns to
-- foreign keys (for embedding citations) through exposed schemas only.
create view sciscape_catalog_v1.catalog_entries with (security_barrier = true) as
select p.id,
       p.key_x,
       p.signature,
       k.public_key,
       p.metadata ->> 'title' as title,
       p.metadata ->> 'abstract' as abstract,
       coalesce(p.metadata -> 'categories', '[]'::jsonb) as categories,
       coalesce(p.metadata -> 'keywords', '[]'::jsonb) as keywords,
       coalesce(p.metadata -> 'display', '[]'::jsonb) as display,
       p.accepted_at,
       p.search_text,
       coalesce(vc.upvotes, 0) as upvotes,
       coalesce(vc.downvotes, 0) as downvotes,
       coalesce(vc.vote_score, 0) as vote_score
  from sciscape_private.publications p
  join sciscape_private.visible_catalog v on v.id = p.id
  join sciscape_private.signing_keys k on k.x = p.key_x
  -- Joined here, not in publications: PostgreSQL passes a caller's LIMIT
  -- into this view only when publications reads it as its sole relation.
  left join sciscape_private.vote_counts vc on vc.publication_id = p.id;

comment on view sciscape_catalog_v1.catalog_entries is
  'Internal security barrier for publications: visible catalog rows and their cheap fields. Not readable by API roles.';

alter view sciscape_catalog_v1.publications reset (security_barrier);

-- A plain view over the barrier, so PostgreSQL flattens it into each query:
-- caller filters run on catalog_entries' cheap fields first, and the derived
-- fields below are computed only for rows that pass them, after ORDER BY and
-- LIMIT where possible. As one security-barrier view, every derived field was
-- computed for every catalog entry before any non-leakproof filter or sort,
-- and wide keyset pages exceeded the API statement timeout.
create or replace view sciscape_catalog_v1.publications as
select p.id,
       p.public_key,
       p.title,
       p.abstract,
       p.categories,
       p.keywords,
       p.display,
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
       p.upvotes,
       p.downvotes,
       p.vote_score,
       (select count(*) from sciscape_private.citation_edges e
         where e.target_id = p.id and e.source_is_paper) as citing_papers,
       -- Use an uncorrelated subquery so PostgreSQL builds the eligible ID
       -- lookup once without blocking flattening of the public view.
       exists (
         select 1 from sciscape_private.citation_edges e
          where e.source_id = p.id
            and (select coalesce(jsonb_object_agg(pub.id, true), '{}'::jsonb)
                   from sciscape_private.publications pub
                   join sciscape_private.visible_catalog parent on parent.id = pub.id
                  where not exists (select 1 from sciscape_private.revocations r where r.key_x = parent.key_x)
                    and (pub.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
                      or pub.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
                ) ? e.target_id
         -- Keep this probe on the source index instead of hashing all edges.
         offset 0
       ) as has_campaign_parent,
       greatest(p.accepted_at, (select max(e.source_accepted_at) from sciscape_private.citation_edges e
                                 where e.target_id = p.id and e.source_is_paper)) as campaign_activity_at
  from sciscape_catalog_v1.catalog_entries p;

revoke all on table sciscape_catalog_v1.catalog_entries from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
