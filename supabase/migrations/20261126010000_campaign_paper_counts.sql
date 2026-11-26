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
       cc.citing_publications,
       cc.citing_publications_24h,
       cc.citing_publications_48h,
       cc.citing_publications_7d,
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
       (select count(distinct c.source_id)
          from sciscape_private.citations c
          join sciscape_private.visible_catalog v on v.id = c.source_id
          join sciscape_private.publications src on src.id = v.id
         where c.target_key = 'sci:sha256:' || p.id
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb)
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
       ) as citing_papers,
       exists (
         select 1 from sciscape_private.citations c
         join sciscape_private.visible_catalog parent on parent.id = substr(c.target_key, 12)
         join sciscape_private.publications pub on pub.id = parent.id
         where c.source_id = p.id and c.target_key like 'sci:sha256:%'
           and not exists (select 1 from sciscape_private.revocations r where r.key_x = parent.key_x)
           and (pub.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
             or pub.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
       ) as has_campaign_parent,
       greatest(p.accepted_at, (select max(v.accepted_at)
          from sciscape_private.citations c
          join sciscape_private.visible_catalog v on v.id = c.source_id
          join sciscape_private.publications src on src.id = v.id
         where c.target_key = 'sci:sha256:' || p.id
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb)
           and not (coalesce(src.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
       )) as campaign_activity_at
  from sciscape_private.publications p
  join sciscape_private.visible_catalog v on v.id = p.id
  join sciscape_private.signing_keys k on k.x = p.key_x
  left join sciscape_private.vote_counts vc on vc.publication_id = p.id
  cross join lateral (
    select count(distinct c.source_id) as citing_publications,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '24 hours') as citing_publications_24h,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '48 hours') as citing_publications_48h,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '7 days') as citing_publications_7d
      from sciscape_private.citations c
      join sciscape_private.visible_catalog s on s.id = c.source_id
     where c.target_key = 'sci:sha256:' || p.id
  ) cc;

comment on column sciscape_catalog_v1.publications.citing_papers is 'Distinct public citing publications without the campaign category.';
comment on column sciscape_catalog_v1.publications.campaign_activity_at is 'Latest catalog admission time of this publication or a public non-campaign publication that directly cites it.';
