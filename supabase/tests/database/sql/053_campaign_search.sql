do $$
declare
  marker jsonb := '{"categories":[{"scheme":"sciscape","code":"campaign"}]}';
  neuro jsonb := '{"categories":[{"scheme":"arxiv","code":"q-bio.NC"}]}';
  root t.pub := t.admit('root', 'editorial-fixture', marker);
  branch t.pub := t.admit('branch', 'other-operator', marker);
  old t.pub := t.admit('older-branch', 'legacy-operator', marker);
  independent t.pub;
  nested t.pub;
  combined t.pub;
  high_fanout t.pub;
  paper t.pub;
  target_list text[] := '{}';
  results jsonb;
  info jsonb;
  next_info jsonb;
  args jsonb := '{"campaign":"neuroscience"}';
begin
  perform sciscape_private.curate_campaign('field', root.id, 'neuroscience', 'add', 'Confirmed placement');
  perform sciscape_private.curate_campaign('parent', branch.id, root.id, 'add', 'Confirmed link');
  perform sciscape_private.curate_campaign('same', old.id, branch.id, 'add', 'Same research question');

  independent := t.admit('unapproved-charter', 'other-operator', marker || jsonb_build_object('citations',
    jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || root.id))), p_target_keys => array['sci:sha256:' || root.id]);
  nested := t.admit('nested', 'legacy-operator', marker || jsonb_build_object('citations',
    jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || old.id))), p_target_keys => array['sci:sha256:' || old.id]);

  perform t.assert(not exists (
    select 1 from sciscape_private.campaign_parents where child_id = nested.id
  ), 'a retired cross-signer alias cannot auto-attach descendants');
  perform sciscape_private.curate_campaign('parent', nested.id, old.id, 'add', 'Reviewed inherited branch');

  for i in 1..5 loop
    paper := t.admit('extra-' || i, 'editorial-fixture', marker);
    target_list := array_append(target_list, 'sci:sha256:' || paper.id);
  end loop;
  high_fanout := t.admit('too-many-parents', 'editorial-fixture', marker || jsonb_build_object('citations', (
    select jsonb_agg(jsonb_build_object('target', value)) from unnest(target_list) as value
  )), p_target_keys => target_list);
  perform t.assert(not exists (
    select 1 from sciscape_private.campaign_parents where child_id = high_fanout.id
  ), 'large parent lists need explicit approval');

  combined := t.admit('needle-combined', 'paper-signer', neuro || jsonb_build_object('citations',
    jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || nested.id),
                      jsonb_build_object('target', 'sci:sha256:' || old.id))),
    p_target_keys => array['sci:sha256:' || nested.id, 'sci:sha256:' || old.id]);
  perform t.admit('needle-tag-only', 'paper-signer', neuro);
  perform t.admit('needle-unapproved', 'paper-signer', jsonb_build_object('citations',
    jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || independent.id))),
    p_target_keys => array['sci:sha256:' || independent.id]);
  perform t.admit('needle-cites-paper', 'paper-signer', jsonb_build_object('citations',
    jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || combined.id))),
    p_target_keys => array['sci:sha256:' || combined.id]);

  results := sciscape_worker_v1.search_catalog(args || '{"q":"needle"}');
  perform t.eq(jsonb_array_length(results), 2, 'field search combines tags and descendants and deduplicates');
  perform t.eq((select jsonb_array_length(r #> '{campaign_matches,cited_campaigns}') from jsonb_array_elements(results) r
    where r ->> 'id' = combined.id), 2, 'scope preserves citations to the equivalent and the grandchild');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.search_catalog(args || '{"membership":"contributions"}')), 1,
    'contributions excludes tag-only papers');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.search_catalog(jsonb_build_object('campaign', old.id))), 1,
    'search by an equivalent digest resolves the same branch');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.search_catalog(args || '{"pageSize":1}')), 2,
    'bounded size includes only the one continuation row');

  begin
    perform sciscape_private.curate_campaign('parent', root.id, nested.id, 'add', 'Cycle');
    raise exception 'cycle should fail';
  exception when invalid_parameter_value then null;
  end;
  perform sciscape_private.curate_campaign('parent', nested.id, branch.id, 'remove', 'Remove through canonical ID');
  perform t.assert(not exists (
    select 1 from sciscape_private.campaign_parents where child_id = nested.id
  ), 'override suppresses inferred parent links through aliases');
  perform t.assert(exists (
    select 1 from sciscape_catalog_v1.publications where id = nested.id and has_campaign_parent
  ), 'effective removal leaves raw citation facts intact');

  for i in 1..21 loop
    perform t.admit('paged-branch-' || i, 'editorial-fixture', marker || jsonb_build_object('citations',
      jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || root.id))), p_target_keys => array['sci:sha256:' || root.id]);
  end loop;
  info := sciscape_worker_v1.campaign_info(root.id);
  perform t.eq(jsonb_array_length(info -> 'children'), 20, 'machine-readable campaign directory pages children');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.campaign_info(branch.id) -> 'equivalents'), 1,
    'canonical campaign shows its equivalent charters');
  next_info := sciscape_worker_v1.campaign_info(root.id, info ->> 'next_child_cursor');
  perform t.eq(jsonb_array_length(next_info -> 'children'), 2, 'child cursor finds the remaining branches');
  perform t.assert(not exists (
    select 1 from jsonb_array_elements(info -> 'children') first_page
    join jsonb_array_elements(next_info -> 'children') second_page using (value)
  ), 'child pages have disjoint results');
  begin
    delete from sciscape_private.campaign_curation where kind = 'same';
    raise exception 'editorial history should be append-only';
  exception when object_not_in_prerequisite_state then null;
  end;

  perform sciscape_private.block('publication', combined.id, 'Hidden fixture', 'operator');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.search_catalog(args)), 1, 'scoped results respect visibility');
end $$;
