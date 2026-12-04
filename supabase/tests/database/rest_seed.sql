-- Seed data for the PostgREST contract test (rest_test.py).
create table t.seed (name text primary key, value text not null);

do $$
declare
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

  insert into t.seed values
    ('target', target.id), ('neural', neural.id), ('other', other.id), ('blocked', blocked.id),
    ('lookup', lookup.id), ('target_key_x', target.key_x), ('other_key_x', other.key_x),
    ('revocation_b64', encode(t.revocation('k-rest-other'), 'base64'));
end $$;

select t.refresh_totals();
select sciscape_private.refresh_campaign_field_activity();
select sciscape_private.refresh_homepage_feed();
