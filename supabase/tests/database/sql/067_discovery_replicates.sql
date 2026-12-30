-- The Edge Function checks signatures. Exercise the database with fixture bytes.
do $$
declare
  p t.pub := t.admit('repeat-paper', 'author');
  k text;
  r jsonb;
begin
  foreach k in array array[
    'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY',
    'jaBl6dC9dH19q73VBwSSwYF7L0UF_aeoT0XZaDlb6tI'
  ] loop
    r := sciscape_private.record_rating(convert_to(jsonb_build_object(
      'schema', 'sciscape-rating/0.1',
      'public_key', jsonb_build_object('kty', 'OKP', 'crv', 'Ed25519', 'x', k),
      'target', 'sci:sha256:' || p.id, 'revision', 1, 'run_id', gen_random_uuid(),
      'assessed_at', '2026-12-25T20:00:00Z', 'assessment', jsonb_build_object(
        'rubric', 'discovery/0.1', 'model', 'fixture',
        'scores', (select jsonb_object_agg(d, jsonb_build_object('score', 2, 'reason', 'Test rating'))
          from unnest(array['consequence','surprise','leverage','insight','wow']) d)))::text, 'UTF8'),
      t.sig(k), null);
    perform t.eq(r ->> 'http_status', '201', 'independent rating accepted');
  end loop;
  perform t.eq((select count(distinct key_x) from sciscape_catalog_v1.ratings
    where publication_id = p.id and model = 'fixture' and revision = 1),
    2::bigint, 'both first revisions visible for the same paper and model');
end $$;
