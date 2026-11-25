-- Optional signed tiling trees and concise results; existing snapshots remain valid.
create or replace view sciscape_catalog_v1.campaigns with (security_barrier = true) as
select e.id, e.event_id, e.key_x, e.slug, e.revision, e.accepted_at as updated_at,
  convert_from(e.record, 'UTF8')::jsonb ->> 'title' as title,
  convert_from(e.record, 'UTF8')::jsonb ->> 'question' as question,
  convert_from(e.record, 'UTF8')::jsonb ->> 'summary' as summary,
  convert_from(e.record, 'UTF8')::jsonb ->> 'status' as status,
  jsonb_build_object('type', c.account_type, 'id', c.account_id) as account,
  convert_from(c.claim, 'UTF8')::jsonb ->> 'name' as publisher_name,
  (select count(*) from jsonb_array_elements_text(convert_from(e.record, 'UTF8')::jsonb -> 'publications') ref
    join sciscape_private.visible_catalog p on p.id = substr(ref, 12)) as publication_count,
  convert_from(e.record, 'UTF8')::jsonb ->> 'main_result' as main_result,
  convert_from(e.record, 'UTF8')::jsonb -> 'tree' as tree,
  coalesce((select jsonb_agg(p.id) from jsonb_array_elements_text(convert_from(e.record, 'UTF8')::jsonb -> 'publications') ref
    join sciscape_private.visible_catalog p on p.id = substr(ref, 12)), '[]'::jsonb) as publication_ids
from sciscape_private.visible_campaigns e
join sciscape_private.account_claims c on c.id = e.claim_id;

create or replace view sciscape_catalog_v1.campaign_updates with (security_barrier = true) as
select e.id, e.event_id, e.revision, e.accepted_at,
  convert_from(e.record, 'UTF8')::jsonb ->> 'title' as title,
  convert_from(e.record, 'UTF8')::jsonb ->> 'question' as question,
  convert_from(e.record, 'UTF8')::jsonb ->> 'summary' as summary,
  convert_from(e.record, 'UTF8')::jsonb ->> 'status' as status,
  replace(encode(e.record, 'base64'), E'\n', '') as record_base64,
  replace(encode(e.signature, 'base64'), E'\n', '') as signature_base64,
  convert_from(e.record, 'UTF8')::jsonb ->> 'main_result' as main_result,
  convert_from(e.record, 'UTF8')::jsonb -> 'tree' as tree
from sciscape_private.campaign_events e
join sciscape_private.visible_campaigns current on current.id = e.id;

