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
                           from sciscape_private.current_account_claims c
                          where c.key_x = p.key_x
                          order by c.account_type, c.account_id, c.checked_at desc, c.id desc) n
                  where n.record ->> 'name' is not null), '[]'::jsonb) as publisher_names
  from sciscape_private.publications p
  join sciscape_private.visible_catalog v on v.id = p.id
  join sciscape_private.signing_keys k on k.x = p.key_x
  cross join lateral (
    select count(distinct c.source_id) as citing_publications,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '24 hours') as citing_publications_24h,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '48 hours') as citing_publications_48h,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '7 days') as citing_publications_7d
      from sciscape_private.citations c
      join sciscape_private.visible_catalog s on s.id = c.source_id
     where c.target_key = 'sci:sha256:' || p.id
  ) cc;

comment on view sciscape_catalog_v1.publications is
  'Public catalog entries: admitted, not blocked. Keyset order: accepted_at desc, id desc.';
comment on column sciscape_catalog_v1.publications.id is 'Publication digest (SCI protocol 8.1.1).';
comment on column sciscape_catalog_v1.publications.public_key is 'Signer public JWK from the verified manifest.';
comment on column sciscape_catalog_v1.publications.accepted_at is 'First catalog admission time.';
comment on column sciscape_catalog_v1.publications.admission_accounts is 'Distinct account objects verified at admission.';
comment on column sciscape_catalog_v1.publications.current_accounts is 'Distinct account objects currently verified (SCI protocol 6.6).';
comment on column sciscape_catalog_v1.publications.publisher_names is 'Display names from the most recently checked current claim per key-account pair; not identity identifiers or proof of authorship.';
comment on column sciscape_catalog_v1.publications.revoked is 'Known verified key revocation. false means none known, not proof of none.';
comment on column sciscape_catalog_v1.publications.search_text is 'simple-config tsvector of title, keywords, abstract. Use plfts(simple).';
comment on column sciscape_catalog_v1.publications.citing_publications is 'Distinct public catalog publications citing this one.';

