-- Content fingerprint of records and public views (time-of-query columns excluded).
select 'settings', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.settings x
union all select 'signing_keys', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.signing_keys x
union all select 'publications', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.publications x
union all select 'search_vectors', count(*), md5(coalesce(string_agg(x::text, '|' order by x.publication_id), '')) from sciscape_private.catalog_search_vectors x
union all select 'locations', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.locations x
union all select 'citations', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.citations x
union all select 'revocations', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.revocations x
union all select 'account_claims', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.account_claims x
union all select 'admission_claims', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.admission_claims x
union all select 'timestamp_proofs', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.timestamp_proofs x
union all select 'block_events', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.block_events x
union all select 'reports', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.reports x
union all select 'jobs', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.jobs x
union all select 'active_blocks', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.active_blocks x
union all select 'catalog.publications', count(*), md5(coalesce(string_agg(row_to_json(x)::text, '|' order by x.id), '')) from sciscape_catalog_v1.publications x
union all select 'catalog.citations', count(*), md5(coalesce(string_agg(row_to_json(x)::text, '|' order by x.source_id, x.position), '')) from sciscape_catalog_v1.citations x
union all select 'visibility', count(*), md5(coalesce(string_agg(x.id || ':' || coalesce(x.blocked_by, '-'), '|' order by x.id), '')) from sciscape_private.publication_visibility x
union all select 'vote_events', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.vote_events x
union all select 'rating_grants', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.rating_grants x
union all select 'rating_events', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.rating_events x
union all select 'rating_details', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.rating_details x
union all select 'vote_claims', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.vote_claims x
union all select 'current_votes', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.current_votes x
union all select 'catalog.ratings', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_catalog_v1.ratings x
union all select 'catalog.rating_details', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_catalog_v1.rating_details x
union all select 'catalog.votes', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_catalog_v1.votes x
union all select 'campaign_fields', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.campaign_fields x
union all select 'campaign_field_subjects', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.campaign_field_subjects x
union all select 'campaign_editorial_events', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from sciscape_private.campaign_editorial_events x
order by 1;
