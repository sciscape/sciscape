-- A known subject can populate a field without editorial approval. Editorial
-- placement is also available for an already signed charter without tags.
do $$
declare
  marker jsonb := '[{"scheme":"sciscape","code":"campaign"}]';
  grammar t.pub;
  branch t.pub;
  materials t.pub;
  unclassified t.pub;
begin
  perform t.eq((select field ->> 'show_when_empty' from jsonb_array_elements(sciscape_worker_v1.campaign_fields()) as field
    where field ->> 'slug' = 'linguistics'), 'false'::text, 'new fields wait for content');
  perform t.eq((select field ->> 'show_when_empty' from jsonb_array_elements(sciscape_worker_v1.campaign_fields()) as field
    where field ->> 'slug' = 'engineering'), 'true'::text, 'existing sections remain listed while empty');

  grammar := t.admit('grammar', 'grammar-owner', jsonb_build_object('categories',
    marker || '[{"scheme":"anzsrc-for-2020","code":"4704"}]'::jsonb));
  branch := t.admit('grammar-branch', 'grammar-owner', jsonb_build_object('categories', marker,
    'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || grammar.id))),
    p_target_keys => array['sci:sha256:' || grammar.id]);
  materials := t.admit('materials', 'materials-owner', jsonb_build_object('categories', marker));
  unclassified := t.admit('unknown', 'unknown-owner', jsonb_build_object('categories',
    marker || '[{"scheme":"community","code":"linguistics"}]'::jsonb));

  perform t.eq((select field_slug from sciscape_private.campaign_subject_matches(
    '[{"scheme":"anzsrc-for-2020","code":"470410"}]')), 'linguistics'::text,
    'the Linguistics mapping accepts codes below the group');
  perform t.eq((select source from sciscape_private.effective_campaign_fields
    where campaign_id = grammar.id and field_slug = 'linguistics'), 'subject'::text,
    'the signed Linguistics tag places the root');
  perform t.eq((select source from sciscape_private.effective_campaign_fields
    where campaign_id = branch.id and field_slug = 'linguistics'), 'inherited'::text,
    'a child of the root inherits Linguistics');
  perform t.assert(not exists (select 1 from sciscape_private.effective_campaign_fields
    where campaign_id in (materials.id, unclassified.id)), 'untagged and unmapped charters stay in All fields');

  perform sciscape_private.set_campaign_decision('field_placement', 'approve', materials.id,
    'engineering', 'Materials processing', 'test editor');
  perform t.assert(exists (select 1 from sciscape_worker_v1.campaign_catalog('roots', 12, p_field => 'engineering') as x
    where x ->> 'id' = materials.id), 'editorial placement lists the original digest in Engineering');
  perform t.eq((select metadata -> 'categories' from sciscape_private.publications where id = materials.id),
    marker, 'the placement preserves the original signed tags');
end
$$;
