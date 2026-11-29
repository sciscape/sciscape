-- Rebuild while normal catalog reads still use the old view. The policy lock
-- pauses eligible writes during this transaction. Replace the public view
-- before the underlying visibility view to match catalog readers' lock order.
set local lock_timeout = '5s';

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
       -- An uncorrelated set lets PostgreSQL share the parent lookup when
       -- filtering or ranking the catalog by this flag.
       p.id in (
         select e.source_id
           from sciscape_private.publications pub
           join sciscape_private.visible_catalog parent on parent.id = pub.id
           join sciscape_private.citation_edges e on e.target_id = pub.id
          where not exists (select 1 from sciscape_private.revocations r where r.key_x = parent.key_x)
            and (pub.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
              or pub.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
       ) as has_campaign_parent,
       greatest(p.accepted_at, (select max(e.source_accepted_at) from sciscape_private.citation_edges e
                                 where e.target_id = p.id and e.source_is_paper)) as campaign_activity_at
  from sciscape_private.publications p
  join sciscape_private.visible_catalog v on v.id = p.id
  join sciscape_private.signing_keys k on k.x = p.key_x
  left join sciscape_private.vote_counts vc on vc.publication_id = p.id;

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
