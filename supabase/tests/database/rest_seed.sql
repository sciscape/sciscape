-- Seed data for the PostgREST contract test (rest_test.py).
create table t.seed (name text primary key, value text not null);

do $$
declare
  r jsonb;
  target t.pub;
  neural t.pub;
  other t.pub;
  blocked t.pub;
  lookup t.pub;
begin
  target := t.admit('rest-target', 'k-rest-target',
    '{"title":"Neural decoding of spikes","abstract":"We study neural decoding.","categories":[{"scheme":"arxiv","code":"cs.LG"},{"scheme":"sciscape","code":"campaign"}],"keywords":["neural","decoding"]}',
    p_domain => 'lab.example');
  neural := t.admit('rest-neural', 'k-rest-neural',
    jsonb_build_object('title', 'Spike sorting', 'abstract', 'Supports earlier neural decoding work.',
      'categories', '[{"scheme":"arxiv","code":"q-bio.NC"}]'::jsonb,
      'citations', jsonb_build_array(
        jsonb_build_object('target', 'sci:sha256:' || target.id, 'relations', jsonb_build_array('supports'), 'reason', 'Replicates'),
        jsonb_build_object('target', 'doi:10.1000/XYZ'))),
    p_domain => 'other.example',
    p_target_keys => array['sci:sha256:' || target.id, 'doi:10.1000/xyz']);
  other := t.admit('rest-other', 'k-rest-other',
    jsonb_build_object('title', 'Unrelated chemistry', 'abstract', 'Nothing about brains.',
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || target.id, 'relations', jsonb_build_array('uses')))),
    p_domain => 'lab.example',
    p_target_keys => array['sci:sha256:' || target.id]);
  blocked := t.admit('rest-blocked', 'k-rest-blocked',
    jsonb_build_object('title', 'Blocked neural decoding paper', 'abstract', 'Hidden.',
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || target.id, 'relations', jsonb_build_array('supports')))),
    p_domain => 'lab.example',
    p_target_keys => array['sci:sha256:' || target.id]);
  perform sciscape_private.block('publication', blocked.id, 'test', 'op');
  lookup := t.make_pub('rest-lookup', 'k-rest-lookup');
  perform t.submit(lookup, array['https://lookup.example/.well-known/sci/archive.json']);
  perform sciscape_private.record_revocation(t.revocation('k-rest-other'), t.sig('rest-rev'));

  -- Distinct admission times for keyset pagination.
  perform t.backdate(target.id, '2026-11-01T00:00:00Z');
  perform t.backdate(neural.id, '2026-11-02T00:00:00Z');
  perform t.backdate(other.id, '2026-11-02T00:00:00Z');

  insert into sciscape_private.rating_grants(key_x, rubric, rater_name)
    values (t.jwk('rest-rater') ->> 'x', 'discovery/0.1', 'Discovery Rater');
  for i in 1..2 loop
    r := sciscape_private.record_rating(convert_to(jsonb_build_object(
      'schema', 'sciscape-rating/0.1', 'public_key', t.jwk('rest-rater'),
      'target', 'sci:sha256:' || target.id, 'revision', i, 'run_id', gen_random_uuid(),
      'assessed_at', '2026-12-24T00:00:00Z', 'assessment', jsonb_build_object(
        'rubric', 'discovery/0.1', 'model', 'fixture',
        'scores', (select jsonb_object_agg(d, jsonb_build_object('score', i, 'reason', 'Test rating'))
          from unnest(array['consequence','surprise','leverage','insight','wow']) d)))::text, 'UTF8'),
      t.sig('rest-rater'), null);
    if r ->> 'http_status' is distinct from '201' then raise exception 'rating fixture failed: %', r; end if;
  end loop;
  r := sciscape_private.record_rating_details(jsonb_build_array(jsonb_build_object(
    'record_base64', encode(convert_to(jsonb_build_object(
      'schema', 'sciscape-rating-details/0.1', 'public_key', t.jwk('rest-rater'), 'rating_id', r ->> 'id',
      'hook', 'Example', 'demonstration', 'Example', 'low_confidence', '[]'::jsonb,
      'findings', '[{"id":"F1","claim":"Test","source":"Results","evidence_quote":"sample evidence",
        "estimates":{"consequence":2,"surprise":2,"leverage":2,"insight":2,"wow":2}}]'::jsonb
    )::text, 'UTF8'), 'base64'), 'signature_base64', encode(t.sig('rest-rater'), 'base64'))), null);
  if r ->> 'ok' is distinct from 'true' then raise exception 'details fixture failed: %', r; end if;
  insert into t.seed values ('rater_x', t.jwk('rest-rater') ->> 'x');
  insert into t.seed values
    ('target', target.id), ('neural', neural.id), ('other', other.id), ('blocked', blocked.id),
    ('lookup', lookup.id), ('target_key_x', target.key_x), ('other_key_x', other.key_x),
    ('revocation_b64', encode(t.revocation('k-rest-other'), 'base64'));
end $$;

select t.refresh_totals();
select sciscape_private.refresh_campaign_field_activity();
select sciscape_private.refresh_homepage_feed();
