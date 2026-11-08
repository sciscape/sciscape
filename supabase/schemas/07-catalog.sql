create view sciscape_private.visible as
 select * from sciscape_private.publications p where not sciscape_private.blocked(p.id,p.public_key->>'x');
create view sciscape_catalog_v1.citations with (security_barrier=true) as
 select p.id as source_id, (c.ordinality-1)::integer as position, c.value->>'target' as target,
 coalesce(c.value->'relations','[]'::jsonb) as relations,c.value->>'reason' as reason,
 c.value->>'target_key' as target_key
 from sciscape_private.visible p cross join lateral jsonb_array_elements(coalesce(p.metadata->'citations','[]'::jsonb)) with ordinality c(value,ordinality)
 where p.accepted_at is not null and not exists(
  select 1 from sciscape_private.publications t where c.value->>'target'='sci:sha256:'||t.id and sciscape_private.blocked(t.id,t.public_key->>'x'));
create view sciscape_catalog_v1.citation_counts with (security_barrier=true) as
 select target_key,count(distinct source_id) as count,now() as updated_at from sciscape_catalog_v1.citations group by target_key;
create view sciscape_catalog_v1.publications with (security_barrier=true) as
 select p.id,p.public_key,p.accepted_at,p.metadata->>'title' as title,p.metadata->>'abstract' as abstract,
 coalesce(p.metadata->'categories','[]'::jsonb) as categories,coalesce(p.metadata->'keywords','[]'::jsonb) as keywords,
 coalesce(p.metadata->'display','[]'::jsonb) as display,
 exists(select 1 from sciscape_private.revocations r where r.x=p.public_key->>'x') as revoked,
 coalesce((select jsonb_agg(distinct jsonb_build_object('type',c.account_type,'id',c.account_id)) from sciscape_private.admission_claims a join sciscape_private.account_claims c on c.id=a.claim_id where a.publication_id=p.id),'[]'::jsonb) as admission_accounts,
 coalesce((select jsonb_agg(distinct jsonb_build_object('type',c.account_type,'id',c.account_id)) from sciscape_private.account_claims c where c.public_key->>'x'=p.public_key->>'x' and c.expires>now() and not exists(select 1 from sciscape_private.revocations r where r.x=c.public_key->>'x')),'[]'::jsonb) as current_accounts,
 (select max(c.checked_at) from sciscape_private.account_claims c where c.public_key->>'x'=p.public_key->>'x') as association_checked_at,
 coalesce((select jsonb_agg(l.descriptor order by l.descriptor) from sciscape_private.locations l where l.publication_id=p.id and l.retrieval_status='available' and not exists(select 1 from sciscape_private.active_blocks b where b.target_type='source' and b.target_value=l.descriptor)),'[]'::jsonb) as descriptors,
 'last_server_check'::text as source_status,
 to_tsvector('simple',coalesce(p.metadata->>'title','')||' '||coalesce(p.metadata->>'abstract','')||' '||coalesce(p.metadata->'keywords','[]'::jsonb)::text) as search_text,
 (select count(distinct c.source_id) from sciscape_catalog_v1.citations c where c.target_key='sci:sha256:'||p.id) as citing_publications,
 (select count(distinct c.source_id) from sciscape_catalog_v1.citations c join sciscape_private.publications s on s.id=c.source_id where c.target_key='sci:sha256:'||p.id and s.accepted_at>now()-interval '24 hours') as citing_publications_24h,
 (select count(distinct c.source_id) from sciscape_catalog_v1.citations c join sciscape_private.publications s on s.id=c.source_id where c.target_key='sci:sha256:'||p.id and s.accepted_at>now()-interval '48 hours') as citing_publications_48h,
 (select count(distinct c.source_id) from sciscape_catalog_v1.citations c join sciscape_private.publications s on s.id=c.source_id where c.target_key='sci:sha256:'||p.id and s.accepted_at>now()-interval '7 days') as citing_publications_7d
 from sciscape_private.visible p where p.accepted_at is not null;
create view sciscape_catalog_v1.totals with (security_barrier=true) as
 select (select count(*) from sciscape_catalog_v1.publications) as publications,
 (select count(*) from (select distinct source_id,target_key from sciscape_catalog_v1.citations) c) as citations,now() as updated_at;
