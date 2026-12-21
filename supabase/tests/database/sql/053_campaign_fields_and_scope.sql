-- Campaign fields, citation-based links, editorial decisions, equivalence,
-- supersession, cycle validation, scoped search, and oversized scope errors.
do $$
declare
  marker jsonb := '[{"scheme":"sciscape","code":"campaign"}]';
  ready_neuro t.pub;
  acq t.pub;
  motion t.pub;
  old_motion t.pub;
  cross_signer t.pub;
  superseded_old t.pub;
  superseded_new t.pub;
  standalone_neuro t.pub;
  history_charter t.pub;
  history_contribution t.pub;
  math_phys t.pub;
  untagged_camp t.pub;
  bg_citation t.pub;
  many_parents t.pub;
  extra_roots text[] := '{}';
  p_acq t.pub;
  p_cross_signer t.pub;
  p_old_motion t.pub;
  p_both t.pub;
  p_subject_only t.pub;
  p_subject_branch t.pub;
  p_superseded t.pub;
  p_multi_branch t.pub;
  late_account_claim bigint;
  rows jsonb;
  info jsonb;
  fields jsonb;
  caught text;
  i integer;
  r_tmp t.pub;
  r_tmp2 t.pub;
  wide_root t.pub;
  wide_target text;
  shared_child_id text;
  frontier_ids text[];
  inside_frontier t.pub;
  outside_frontier t.pub;
begin
  -- 1. Pilot Neuroscience campaigns + hierarchy.
  ready_neuro := t.admit('ready-neuro', 'neuro-owner',
    jsonb_build_object('title', 'Campaign: How can a ReadyNeuro extension help?', 'categories', marker));
  acq := t.admit('ready-neuro-acq', 'neuro-owner',
    jsonb_build_object('title', 'Campaign: Acquisition', 'categories', marker,
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || ready_neuro.id))),
    p_target_keys => array['sci:sha256:' || ready_neuro.id]);
  motion := t.admit('ready-neuro-motion', 'neuro-owner',
    jsonb_build_object('title', 'Campaign: Motion censoring', 'categories', marker,
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || acq.id))),
    p_target_keys => array['sci:sha256:' || acq.id]);

  -- An older equivalent charter by another signer.
  old_motion := t.admit('old-motion-charter', 'other-neuro-owner',
    jsonb_build_object('title', 'Campaign: Legacy motion artifact mitigation', 'categories', marker));

  -- A new charter by another signer joins the tree with no citing papers.
  cross_signer := t.admit('cross-signer-branch', 'third-party-owner',
    jsonb_build_object('title', 'Campaign: ReadyNeuro extension for independent work', 'categories', marker,
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || ready_neuro.id))),
    p_target_keys => array['sci:sha256:' || ready_neuro.id]);

  -- Background reading citation (same signer) that an editor suppresses.
  bg_citation := t.admit('bg-reading', 'neuro-owner',
    jsonb_build_object('title', 'Campaign: Separate question citing ReadyNeuro as background', 'categories', marker,
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || ready_neuro.id))),
    p_target_keys => array['sci:sha256:' || ready_neuro.id]);

  -- Standalone subject-tagged charters: Neuroscience (q-bio.NC), Mathematical Physics (math.MP), untagged.
  standalone_neuro := t.admit('standalone-neuro', 'standalone-owner',
    jsonb_build_object('title', 'Campaign: Connectome wiring rules',
      'categories', marker || '[{"scheme":"arxiv","code":"q-bio.NC"}]'::jsonb));
  math_phys := t.admit('math-phys', 'phys-owner',
    jsonb_build_object('title', 'Campaign: Spectral gaps in quantum spin chains',
      'categories', marker || '[{"scheme":"arxiv","code":"math.MP"}]'::jsonb));
  untagged_camp := t.admit('untagged-camp', 'misc-owner',
    jsonb_build_object('title', 'Campaign: Open replication methods', 'categories', marker));

  -- Superseded pair (not equivalent).
  superseded_old := t.admit('superseded-old', 'neuro-owner',
    jsonb_build_object('title', 'Campaign: Motor cortex v1', 'categories', marker));
  superseded_new := t.admit('superseded-new', 'neuro-owner',
    jsonb_build_object('title', 'Campaign: Motor cortex v2', 'categories', marker));

  -- Five campaign citations across signing keys exceed the four-parent inference limit.
  for i in 1..5 loop
    r_tmp := t.admit('cap-parent-' || i, 'cap-parent-owner-' || i,
      jsonb_build_object('title', 'Campaign: Cap parent ' || i, 'categories', marker));
    extra_roots := array_append(extra_roots, 'sci:sha256:' || r_tmp.id);
  end loop;
  many_parents := t.admit('many-parents', 'cap-owner',
    jsonb_build_object('title', 'Campaign: Cites five parents', 'categories', marker,
      'citations', (select jsonb_agg(jsonb_build_object('target', t_key)) from unnest(extra_roots) t_key)),
    p_target_keys => extra_roots);

  -- Check inference rules BEFORE editorial decisions.
  perform t.assert(exists (
    select 1 from sciscape_private.effective_campaign_parents
     where child_id = acq.id and parent_id = ready_neuro.id and source = 'inferred'
  ), 'same-signer parent link inferred');
  perform t.assert(exists (
    select 1 from sciscape_private.effective_campaign_parents
     where child_id = cross_signer.id and parent_id = ready_neuro.id and source = 'inferred'
  ), 'campaign citation across signing keys infers a parent link');
  perform t.eq((sciscape_worker_v1.campaign_info(cross_signer.id) ->> 'canonical_citing_papers')::bigint, 0::bigint,
    'the new subcampaign starts with zero citing papers');
  perform t.assert(not exists (
    select 1 from sciscape_private.effective_campaign_parents where child_id = many_parents.id
  ), 'more than 4 cited campaigns are not auto-inferred');

  -- Editorial decisions: place ReadyNeuro in neuroscience, suppress bg_citation, approve equivalence & supersession.
  perform sciscape_private.set_campaign_decision('field_placement', 'approve', ready_neuro.id, 'neuroscience', 'Pilot neuroscience branch', 'claire');
  perform sciscape_private.set_campaign_decision('subcampaign_of', 'suppress', bg_citation.id, ready_neuro.id, 'Background reading citation only', 'claire');
  perform sciscape_private.set_campaign_decision('same_question_as', 'approve', old_motion.id, motion.id, 'Equivalent motion censoring question', 'claire');
  perform sciscape_private.set_campaign_decision('superseded_by', 'approve', superseded_old.id, superseded_new.id, 'Replaced by broader motor cortex charter', 'claire');
  perform sciscape_private.set_campaign_decision('field_placement', 'approve', superseded_new.id, 'neuroscience', 'Pilot neuroscience branch', 'claire');

  -- Verify suppression worked and is reversible.
  perform t.assert(not exists (
    select 1 from sciscape_private.effective_campaign_parents where child_id = bg_citation.id and parent_id = ready_neuro.id
  ), 'suppressed inferred link removed from effective graph');

  -- A campaign citing an equivalent alias attaches to the canonical parent.
  r_tmp := t.admit('boundary-child', 'other-neuro-owner',
    jsonb_build_object('title', 'Campaign: New question citing an equivalent charter', 'categories', marker,
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || old_motion.id))),
    p_target_keys => array['sci:sha256:' || old_motion.id]);
  perform t.assert(exists (
    select 1 from sciscape_private.effective_campaign_parents
     where child_id = r_tmp.id and parent_id = motion.id and source = 'inferred'
  ), 'citation to an equivalent alias attaches to its canonical campaign');
  perform t.eq(
    (select r -> 'cited_targets' from sciscape_worker_v1.campaign_catalog('branches', 49, array['sci:sha256:' || motion.id]) r
      where r ->> 'id' = r_tmp.id),
    jsonb_build_array(old_motion.id),
    'a branch row names the equivalent charter it cited');
  -- When the subcampaign itself has an equivalent, that charter's citations count too.
  r_tmp2 := t.admit('boundary-child-twin', 'other-neuro-owner',
    jsonb_build_object('title', 'Campaign: Same new question citing the canonical charter', 'categories', marker,
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || motion.id))),
    p_target_keys => array['sci:sha256:' || motion.id]);
  perform sciscape_private.set_campaign_decision('same_question_as', 'approve', r_tmp.id, r_tmp2.id, 'Twin subquestion', 'claire');
  perform t.eq(
    (select r -> 'cited_targets' from sciscape_worker_v1.campaign_catalog('branches', 49, array['sci:sha256:' || motion.id]) r
      where r ->> 'id' = r_tmp2.id),
    (select jsonb_agg(x order by x) from unnest(array[motion.id, old_motion.id]) x),
    'a branch row includes citations from the subcampaign''s own equivalents');
  perform sciscape_private.set_campaign_decision('same_question_as', 'clear', r_tmp.id, r_tmp2.id, 'Clear twin subquestion', 'claire');

  -- Verify cycle rejection after resolving equivalents.
  begin
    perform sciscape_private.set_campaign_decision('subcampaign_of', 'approve', ready_neuro.id, old_motion.id, 'Should fail cycle', 'claire');
    raise exception 'expected cycle error';
  exception when invalid_parameter_value then
    caught := sqlerrm;
    perform t.assert(caught like '%cycle%', 'cycle detected through equivalence: ' || caught);
  end;

  -- Clearing a suppression must not restore an edge that closes a cycle.
  perform sciscape_private.set_campaign_decision('subcampaign_of', 'approve', ready_neuro.id, bg_citation.id, 'Associate the opposite direction', 'claire');
  begin
    perform sciscape_private.set_campaign_decision('subcampaign_of', 'clear', bg_citation.id, ready_neuro.id, 'Should fail cycle', 'claire');
    raise exception 'expected cycle error when clearing suppression';
  exception when invalid_parameter_value then
    perform t.assert(sqlerrm like '%cycle%', 'cycle detected when restoring an inferred link');
  end;
  perform sciscape_private.set_campaign_decision('subcampaign_of', 'clear', ready_neuro.id, bg_citation.id, 'Remove test-only approval', 'claire');

  -- Clearing an equivalence can expose two opposing links hidden by canonicalization.
  perform sciscape_private.set_campaign_decision('same_question_as', 'approve', untagged_camp.id, bg_citation.id, 'Test equivalence', 'claire');
  perform sciscape_private.set_campaign_decision('subcampaign_of', 'approve', untagged_camp.id, bg_citation.id, 'Test forward link', 'claire');
  perform sciscape_private.set_campaign_decision('subcampaign_of', 'approve', bg_citation.id, untagged_camp.id, 'Test reverse link', 'claire');
  begin
    perform sciscape_private.set_campaign_decision('same_question_as', 'clear', untagged_camp.id, bg_citation.id, 'Should fail cycle', 'claire');
    raise exception 'expected cycle error when clearing equivalence';
  exception when invalid_parameter_value then
    perform t.assert(sqlerrm like '%cycle%', 'cycle detected when clearing equivalence');
  end;
  perform sciscape_private.set_campaign_decision('subcampaign_of', 'clear', untagged_camp.id, bg_citation.id, 'Clear test link', 'claire');
  perform sciscape_private.set_campaign_decision('subcampaign_of', 'clear', bg_citation.id, untagged_camp.id, 'Clear test link', 'claire');
  perform sciscape_private.set_campaign_decision('same_question_as', 'clear', untagged_camp.id, bg_citation.id, 'Clear test equivalence', 'claire');

  -- Verify default field placement rules.
  perform t.assert(exists (
    select 1 from sciscape_private.effective_campaign_fields
     where campaign_id = acq.id and field_slug = 'neuroscience' and source = 'inherited' and search_approved
  ), 'ReadyNeuro child inherits neuroscience with search_approved=true');
  perform t.assert(exists (
    select 1 from sciscape_private.effective_campaign_fields
     where campaign_id = standalone_neuro.id and field_slug = 'neuroscience' and source = 'subject' and not search_approved
  ), 'standalone q-bio.NC charter appears in neuroscience directory without search approval');
  perform t.eq(
    (select array_agg(field_slug order by field_slug) from sciscape_private.effective_campaign_fields where campaign_id = standalone_neuro.id),
    array['neuroscience'], 'an exact neuroscience tag displaces Biology’s broader match');
  perform t.eq(
    (select array_agg(field_slug order by field_slug) from sciscape_private.effective_campaign_fields where campaign_id = math_phys.id),
    array['mathematics', 'physics'],
    'math.MP charter appears under both mathematics and physics');
  perform t.assert(not exists (
    select 1 from sciscape_private.effective_campaign_fields where campaign_id = untagged_camp.id
  ), 'untagged charter without parent has no field placement (All campaigns only)');

  -- Directory listing for neuroscience includes ReadyNeuro, standalone_neuro, and superseded_new,
  -- but excludes nested campaigns, equivalent aliases, and campaigns in other fields.
  select jsonb_agg(row ->> 'id') into rows
    from sciscape_worker_v1.campaign_catalog('roots', 50, '{}', null, null, 'neuroscience') row;
  perform t.assert(rows ? ready_neuro.id and rows ? standalone_neuro.id and rows ? superseded_new.id,
    'neuroscience directory lists approved roots and subject-tagged standalone campaigns');
  perform t.assert(not (rows ? acq.id) and not (rows ? cross_signer.id) and not (rows ? old_motion.id) and not (rows ? math_phys.id),
    'neuroscience directory excludes subcampaigns, aliases, and other fields');

  -- The combobox offers the field scope and its campaigns by field or title.
  rows := sciscape_worker_v1.campaign_suggestions('phy');
  perform t.eq(rows, '[{"scope":"physics","label":"Physics"}]'::jsonb,
    'an incomplete field shows the field without campaign titles');
  rows := sciscape_worker_v1.campaign_suggestions(' Physics ');
  perform t.eq(rows #>> '{0,scope}', 'physics', 'the exact field comes first');
  perform t.eq(rows #>> '{1,scope}', math_phys.id, 'the complete field offers a campaign that omits its name');
  perform t.eq(jsonb_array_length(rows), 2, 'a field lookup has at most one campaign suggestion');
  perform t.eq(sciscape_worker_v1.campaign_suggestions('ensoring'), '[]'::jsonb,
    'title matches start at a word boundary');
  rows := sciscape_worker_v1.campaign_suggestions('readyneuro extension');
  perform t.eq(rows #>> '{0,scope}', ready_neuro.id, 'a broad title match prefers the root over a matching branch');
  rows := sciscape_worker_v1.campaign_suggestions('independent work');
  perform t.eq(rows #>> '{0,scope}', cross_signer.id, 'a more specific title can still find the branch');
  rows := sciscape_worker_v1.campaign_suggestions('motion');
  perform t.eq(rows #>> '{0,scope}', motion.id, 'title matching finds canonical subcampaigns');
  perform t.eq(jsonb_array_length(rows), 1, 'title matching omits equivalent aliases');
  perform t.eq(sciscape_worker_v1.campaign_suggestions('%_'), '[]'::jsonb, 'query punctuation is literal');

  -- Admit research papers covering every scoped search path.
  p_acq := t.admit('paper-acq', 'author-1',
    jsonb_build_object('title', 'High-density EEG motion censoring', 'abstract', 'Acquisition study.',
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || acq.id))),
    p_target_keys => array['sci:sha256:' || acq.id]);
  p_old_motion := t.admit('paper-old-motion', 'author-2',
    jsonb_build_object('title', 'Motion censoring in infant fMRI', 'abstract', 'Cites older equivalent charter.',
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || old_motion.id))),
    p_target_keys => array['sci:sha256:' || old_motion.id]);
  p_both := t.admit('paper-both', 'author-3',
    jsonb_build_object('title', 'Neural decoding with motion censoring', 'abstract', 'Both subject tag and campaign citation.',
      'categories', '[{"scheme":"arxiv","code":"q-bio.NC"}]'::jsonb,
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || motion.id))),
    p_target_keys => array['sci:sha256:' || motion.id]);
  p_subject_only := t.admit('paper-subject-only', 'author-4',
    jsonb_build_object('title', 'Neural decoding from cortical arrays', 'abstract', 'Subject tag only.',
      'categories', '[{"scheme":"arxiv","code":"q-bio.NC"}]'::jsonb));
  p_subject_branch := t.admit('paper-subject-branch', 'author-5',
    jsonb_build_object('title', 'Neural decoding on a subject-mapped branch', 'abstract', 'Cites a subject-tagged charter only.',
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || standalone_neuro.id))),
    p_target_keys => array['sci:sha256:' || standalone_neuro.id]);
  p_superseded := t.admit('paper-superseded', 'author-6',
    jsonb_build_object('title', 'Older motor cortex paper', 'abstract', 'Cites superseded charter.',
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || superseded_old.id))),
    p_target_keys => array['sci:sha256:' || superseded_old.id]);
  p_multi_branch := t.admit('paper-multi-branch', 'author-7',
    jsonb_build_object('title', 'Dual branch motion censoring benchmark', 'abstract', 'Cites both Acquisition and Motion censoring.',
      'citations', jsonb_build_array(
        jsonb_build_object('target', 'sci:sha256:' || acq.id),
        jsonb_build_object('target', 'sci:sha256:' || motion.id))),
    p_target_keys => array['sci:sha256:' || acq.id, 'sci:sha256:' || motion.id]);

  p_cross_signer := t.admit('paper-cross-signer', 'author-8',
    jsonb_build_object('title', 'Independent replication', 'abstract', 'Cites the new cross-signer branch.',
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || cross_signer.id))),
    p_target_keys => array['sci:sha256:' || cross_signer.id]);

  info := sciscape_worker_v1.campaign_branch_papers(ready_neuro.id, 51);
  perform t.eq(jsonb_array_length(info -> 'papers'), 5, 'branch feed deduplicates direct and descendant papers');
  perform t.assert(not (info ? 'total'), 'branch feed does not return an exact total');
  rows := info -> 'papers';
  perform t.assert(info -> 'papers' @> jsonb_build_array(
    jsonb_build_object('id', p_old_motion.id), jsonb_build_object('id', p_multi_branch.id)),
    'root feed includes a grandchild equivalent and a paper citing two branches');
  perform t.eq(info -> 'papers', sciscape_worker_v1.campaign_branch_papers(ready_neuro.id, 5) -> 'papers',
    'the same papers are selected in a stable order');
  perform t.eq(sciscape_worker_v1.campaign_branch_papers(old_motion.id, 51),
    sciscape_worker_v1.campaign_branch_papers(motion.id, 51), 'equivalent pages share a paper feed');
  info := sciscape_worker_v1.campaign_branch_papers(ready_neuro.id, 1);
  perform t.eq(info -> 'papers', jsonb_build_array(rows -> 0), 'one-paper page returns the first distinct paper');
  info := sciscape_worker_v1.campaign_branch_papers(
    ready_neuro.id, 1, (info #>> '{papers,0,accepted_at}')::timestamptz, info #>> '{papers,0,id}');
  perform t.eq(info -> 'papers', jsonb_build_array(rows -> 1), 'the next one-paper page returns the second distinct paper');

  -- Directory activity uses distinct branch papers and ranks before applying the limit.
  info := sciscape_worker_v1.campaign_tree(array[ready_neuro.id], 1);
  perform t.eq(
    (select jsonb_agg(jsonb_build_object('id', r -> 'id', 'targets', r -> 'targets') order by n)
       from jsonb_array_elements(info -> 'rows') with ordinality a(r, n)),
    (select jsonb_agg(jsonb_build_object('id', r -> 'id', 'targets', r -> 'targets') order by n)
       from sciscape_worker_v1.campaign_catalog('branches', 49, array['sci:sha256:' || ready_neuro.id])
            with ordinality a(r, n)),
    'the batched tree has the same first-level order and edges');
  perform t.eq(info -> 'partial', 'true'::jsonb, 'one-level traversal detects an unvisited frontier');
  info := sciscape_worker_v1.campaign_tree(array[ready_neuro.id]);
  perform t.eq(info -> 'partial', 'false'::jsonb, 'a complete multi-level tree is not marked partial');
  perform t.eq(sciscape_worker_v1.campaign_tree(array[ready_neuro.id, null]), info,
    'an empty root entry does not interrupt traversal');
  perform t.assert(info -> 'rows' @> jsonb_build_array(jsonb_build_object('id', motion.id)),
    'the batched tree includes grandchildren');
  perform t.assert(not (info -> 'rows' @> jsonb_build_array(jsonb_build_object('id', old_motion.id))),
    'the batched tree uses canonical children');
  perform sciscape_private.block('publication', motion.id, 'check tree moderation', 'claire');
  perform t.assert(not (sciscape_worker_v1.campaign_tree(array[ready_neuro.id]) -> 'rows'
    @> jsonb_build_array(jsonb_build_object('id', motion.id))), 'the tree hides a newly blocked branch');
  perform sciscape_private.clear_block('publication', motion.id, 'restore test branch', 'claire');
  info := sciscape_worker_v1.campaign_directory_page(1) -> 'rows' -> 0;
  perform t.eq(info ->> 'id', ready_neuro.id, 'the most active branch ranks first');
  perform t.eq((info ->> 'papers_24h')::bigint, 5::bigint,
    'recent activity counts shared descendants and equivalent charters once');
  info := sciscape_worker_v1.campaign_directory_page(1, now(), 'neuroscience') -> 'rows' -> 0;
  perform t.eq(info ->> 'id', ready_neuro.id, 'field filter selects the same leading root');
  perform t.eq((info ->> 'papers_24h')::bigint, 5::bigint, 'a field filter preserves full branch activity');
  perform t.assert(not exists (
    select 1 from jsonb_array_elements(sciscape_worker_v1.campaign_directory_page(
      51, now(), null, 5, (info ->> 'accepted_at')::timestamptz, ready_neuro.id) -> 'rows') r
    where r ->> 'id' = ready_neuro.id
  ), 'the activity cursor does not repeat the leading root');
  perform t.backdate(p_cross_signer.id, now() - interval '24 hours');
  info := sciscape_worker_v1.campaign_directory_page(1) -> 'rows' -> 0;
  perform t.eq((info ->> 'papers_24h')::bigint, 4::bigint, 'activity excludes papers at the cutoff');
  perform t.backdate(p_cross_signer.id, now());
  perform sciscape_private.block('publication', p_cross_signer.id, 'hide test paper', 'claire');
  info := sciscape_worker_v1.campaign_directory_page(1) -> 'rows' -> 0;
  perform t.eq((info ->> 'papers_24h')::bigint, 4::bigint, 'activity excludes newly blocked papers');
  perform sciscape_private.clear_block('publication', p_cross_signer.id, 'restore test paper', 'claire');

  perform t.eq((sciscape_worker_v1.campaign_directory_page(1) ->> 'as_of')::timestamptz,
    now(), 'the database supplies the initial cutoff');
  begin
    perform sciscape_worker_v1.campaign_directory_page(1, now() - interval '2 hours');
    raise exception 'an expired ranking cutoff must fail';
  exception when invalid_parameter_value then
    null;
  end;

  -- Account verification after admission must also work inside a campaign scope.
  late_account_claim := t.add_claim('author-1', 'github', 'scoped-acquisition');
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object(
    'campaign', ready_neuro.id, 'account', 'github:scoped-acquisition'));
  perform t.eq(jsonb_array_length(rows), 1, 'campaign search matches a currently verified signing key');
  perform t.eq(rows #>> '{0,id}', p_acq.id, 'current account matches a paper in its parent campaign');
  perform t.eq(sciscape_worker_v1.search_catalog(jsonb_build_object(
    'campaign', motion.id, 'account', 'github:scoped-acquisition')), '[]'::jsonb,
    'current account cannot match outside the campaign scope');
  update sciscape_private.account_claims set expires_at = now() where id = late_account_claim;
  perform t.eq(sciscape_worker_v1.search_catalog(jsonb_build_object(
    'campaign', ready_neuro.id, 'account', 'github:scoped-acquisition')), '[]'::jsonb,
    'an expired current account no longer matches in campaign search');

  -- Test field-wide search: campaign=neuroscience (blank query browses scope).
  rows := sciscape_worker_v1.search_catalog('{"campaign":"neuroscience","sort":"latest"}');
  perform t.eq(jsonb_array_length(rows), 7, 'neuroscience field search includes papers from all placed branches');
  perform t.assert(exists (select 1 from jsonb_array_elements(rows) r where r ->> 'id' = p_cross_signer.id),
    'the paper citing the new branch is included in field search');
  perform t.eq((sciscape_worker_v1.campaign_info(cross_signer.id) ->> 'canonical_citing_papers')::bigint, 1::bigint,
    'the new subcampaign counts its paper');
  perform t.eq((sciscape_worker_v1.campaign_info(ready_neuro.id) ->> 'canonical_citing_papers')::bigint, 0::bigint,
    'a paper citing a child does not increase the parent direct paper count');
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('campaign', ready_neuro.id, 'sort', 'latest'));
  perform t.assert(exists (select 1 from jsonb_array_elements(rows) r where r ->> 'id' = p_cross_signer.id),
    'the paper is also included in the parent campaign search');

  perform sciscape_private.set_campaign_decision('subcampaign_of', 'suppress', cross_signer.id, ready_neuro.id, 'Treat as a reference', 'claire');
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('campaign', ready_neuro.id, 'sort', 'latest'));
  perform t.assert(not exists (select 1 from jsonb_array_elements(rows) r where r ->> 'id' = p_cross_signer.id),
    'detaching a branch removes its papers from the parent campaign search');
  perform t.assert(exists (select 1 from sciscape_private.citations c
    where c.source_id = cross_signer.id and c.target_key = 'sci:sha256:' || ready_neuro.id),
    'detaching a branch preserves the signed citation');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.campaign_branch_papers(ready_neuro.id, 51) -> 'papers'), 4,
    'detaching a subcampaign removes its paper from the parent feed');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.campaign_branch_papers(cross_signer.id, 51) -> 'papers'), 1,
    'detaching a subcampaign preserves its own feed');
  perform sciscape_private.set_campaign_decision('subcampaign_of', 'clear', cross_signer.id, ready_neuro.id, 'Restore inferred link', 'claire');

  rows := sciscape_worker_v1.search_catalog('{"campaign":"neuroscience","sort":"latest"}');

  perform sciscape_private.set_campaign_decision('field_placement', 'suppress', cross_signer.id, 'neuroscience', 'Suppress field placement', 'claire');
  rows := sciscape_worker_v1.search_catalog('{"campaign":"neuroscience","contributions_only":true,"sort":"latest"}');
  perform t.assert(not exists (select 1 from jsonb_array_elements(rows) r where r ->> 'id' = p_cross_signer.id),
    'a suppressed field placement removes campaign contributions from field search');
  fields := sciscape_private.campaign_field_summary(sciscape_private.campaign_field_paper_counts());
  perform t.eq((select (f ->> 'paper_count')::bigint from jsonb_array_elements(fields) f where f ->> 'slug' = 'neuroscience'),
    6::bigint, 'a suppressed field placement removes campaign contributions from the field count');
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('campaign', ready_neuro.id, 'sort', 'latest'));
  perform t.assert(exists (select 1 from jsonb_array_elements(rows) r where r ->> 'id' = p_cross_signer.id),
    'suppressing a field placement leaves direct campaign scope intact');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.campaign_branch_papers(ready_neuro.id, 51) -> 'papers'), 5,
    'changing a field placement leaves a digest-scoped feed intact');
  perform sciscape_private.set_campaign_decision('field_placement', 'clear', cross_signer.id, 'neuroscience', 'Restore field placement', 'claire');

  rows := sciscape_worker_v1.search_catalog('{"campaign":"neuroscience","sort":"latest"}');

  -- Verify p_both appears once with BOTH subject and campaign match reasons.
  perform t.assert(exists (
    select 1 from jsonb_array_elements(rows) r
     where r ->> 'id' = p_both.id
       and jsonb_array_length(r #> '{match_reasons,subjects}') = 1
       and jsonb_array_length(r #> '{match_reasons,campaigns}') = 1
  ), 'paper matching both subject and campaign appears once with both match reasons');

  -- Verify p_old_motion reports the exact cited alias ID and canonical ID.
  perform t.assert(exists (
    select 1 from jsonb_array_elements(rows) r
     where r ->> 'id' = p_old_motion.id
       and r #>> '{match_reasons,campaigns,0,cited_id}' = old_motion.id
       and r #>> '{match_reasons,campaigns,0,canonical_id}' = motion.id
  ), 'paper citing equivalent alias reports exact cited_id and canonical_id');

  -- Verify p_multi_branch appears once with both cited charters in match_reasons.
  perform t.assert(exists (
    select 1 from jsonb_array_elements(rows) r
     where r ->> 'id' = p_multi_branch.id
       and jsonb_array_length(r #> '{match_reasons,campaigns}') = 2
  ), 'paper reached through multiple branches appears once with both campaign reasons');

  -- Test contributions_only=true excludes subject-only paper.
  rows := sciscape_worker_v1.search_catalog('{"campaign":"neuroscience","contributions_only":true,"sort":"latest"}');
  perform t.eq(jsonb_array_length(rows), 6, 'contributions_only excludes subject-only paper');
  perform t.assert(not exists (
    select 1 from jsonb_array_elements(rows) r where r ->> 'id' = p_subject_only.id
  ), 'subject-only paper omitted when contributions_only=true');

  -- Test scoped text search composition: q="motion censoring" within Acquisition digest.
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object(
    'campaign', acq.id, 'q', 'motion censoring', 'sort', 'relevance'));
  perform t.eq(jsonb_array_length(rows), 4, 'digest scope includes descendants and equivalents');

  -- Test searching by older equivalent digest starts at canonical branch.
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object(
    'campaign', old_motion.id, 'sort', 'latest'));
  perform t.eq(jsonb_array_length(rows), 3, 'searching by alias digest resolves canonical equivalence group');

  -- Test superseded charter does NOT pool into replacement search without equivalence.
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object(
    'campaign', superseded_new.id, 'sort', 'latest'));
  perform t.eq(jsonb_array_length(rows), 0, 'superseded charter papers are not pooled without equivalence');

  perform t.eq(jsonb_array_length(sciscape_worker_v1.campaign_branch_papers(superseded_old.id, 51) -> 'papers'), 1,
    'the old campaign retains its historical paper feed');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.campaign_branch_papers(superseded_new.id, 51) -> 'papers'), 0,
    'a replacement does not inherit citations through supersession alone');

  -- Test discovery RPCs.
  fields := sciscape_private.campaign_field_summary(sciscape_private.campaign_field_paper_counts());
  perform t.assert(jsonb_array_length(fields) >= 10, 'campaign_fields returns seeded disciplines');
  -- The daily sidebar includes a twelve-hour-old paper and excludes a twenty-five-hour-old paper.
  perform t.backdate(p_subject_branch.id, now() - interval '12 hours');
  perform t.backdate(p_cross_signer.id, now() - interval '25 hours');
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'refresh the daily activity snapshot');
  fields := sciscape_worker_v1.campaign_field_activity();
  perform t.eq(fields ->> 'hours', '24', 'field activity always uses the rolling 24-hour window');
  perform t.eq(fields #>> '{fields,0,slug}', 'neuroscience', 'the field with new papers is ranked first');
  perform t.eq(fields #>> '{fields,0,papers}', '6',
    'daily activity counts distinct subject matches and campaign contributions from the last 24 hours');
  perform t.eq(fields #>> '{fields,0,campaign_id}', ready_neuro.id,
    'the most active root includes contributions to its descendants and equivalents');
  fields := sciscape_private.campaign_field_summary(sciscape_private.campaign_field_paper_counts());
  perform t.eq((select (f ->> 'paper_count')::bigint from jsonb_array_elements(fields) f where f ->> 'slug' = 'neuroscience'),
    7::bigint, 'field counts include the new branch paper after its inferred link is restored');
  perform t.eq(sciscape_worker_v1.campaign_scope('neuroscience'),
    '{"label":"Neuroscience","canonical_id":null}'::jsonb, 'field chip lookup returns the field label');
  perform t.eq(sciscape_worker_v1.campaign_scope(old_motion.id),
    jsonb_build_object('label', 'Campaign: Motion censoring', 'canonical_id', motion.id),
    'campaign chip lookup returns the canonical title and digest for an alias');
  perform t.assert(sciscape_worker_v1.campaign_scope(p_acq.id) is null,
    'campaign chip lookup omits papers');
  info := sciscape_worker_v1.campaign_info(old_motion.id);
  perform t.eq(info ->> 'canonical_id', motion.id, 'campaign_info on alias returns canonical_id');
  perform t.eq((info ->> 'is_canonical')::boolean, false, 'alias marked non-canonical');
  perform t.eq(info #>> '{same_question_as,canonical_id}', motion.id, 'same_question_as metadata returned');
  info := sciscape_worker_v1.campaign_info(superseded_old.id);
  perform t.eq(info #>> '{superseded_by,id}', superseded_new.id, 'superseded_by metadata returned');

  -- Test unknown scope error (P0002).
  begin
    perform sciscape_worker_v1.search_catalog('{"campaign":"not-a-field"}');
    raise exception 'expected unknown campaign scope error';
  exception when no_data_found then
    null;
  end;

  -- Test oversized scope error (54000) via campaign_scope.max_charters setting.
  update sciscape_private.settings set value = '{"max_charters": 2}' where key = 'campaign_scope';
  begin
    perform sciscape_worker_v1.search_catalog('{"campaign":"neuroscience"}');
    raise exception 'expected oversized scope error';
  exception when program_limit_exceeded then
    null;
  end;
  update sciscape_private.settings set value = '{"max_charters": 500}' where key = 'campaign_scope';

  -- An independent Biology tag still allows a multi-field campaign and paper.
  r_tmp := t.admit('dual-tag-charter', 'dual-owner', jsonb_build_object('title', 'Campaign: Cross-field research',
    'categories', marker || '[{"scheme":"arxiv","code":"q-bio.NC"},{"scheme":"arxiv","code":"q-bio.GN"}]'::jsonb));
  perform t.eq((select array_agg(field_slug order by field_slug)
    from sciscape_private.effective_campaign_fields where campaign_id = r_tmp.id),
    array['biology', 'neuroscience'], 'an independent Biology tag still supports a second field');

  r_tmp := t.admit('dual-tag-paper', 'dual-author', jsonb_build_object('title', 'Cross-field paper',
    'categories', '[{"scheme":"arxiv","code":"q-bio.NC"},{"scheme":"arxiv","code":"q-bio.GN"}]'::jsonb));
  rows := sciscape_worker_v1.search_catalog('{"campaign":"biology","sort":"latest"}');
  perform t.eq(jsonb_array_length(rows), 1, 'Biology search excludes papers tagged only with q-bio.NC');
  perform t.eq(rows #>> '{0,id}', r_tmp.id, 'Biology search keeps the independently tagged paper');
  perform t.eq(rows #> '{0,match_reasons,subjects}', '[{"scheme":"arxiv","code":"q-bio.GN"}]'::jsonb,
    'Biology search explains the tag that actually matched');
  fields := sciscape_private.campaign_field_summary(sciscape_private.campaign_field_paper_counts());
  perform t.eq((select (f ->> 'paper_count')::bigint from jsonb_array_elements(fields) f where f ->> 'slug' = 'biology'),
    1::bigint, 'Biology directory counts the same subject papers as scoped search');

  -- An editorial assignment can explicitly place a single-tag campaign in both fields.
  perform sciscape_private.set_campaign_decision('field_placement', 'approve', standalone_neuro.id, 'biology', 'Cross-field pilot', 'claire');
  perform t.eq((select array_agg(field_slug order by field_slug)
    from sciscape_private.effective_campaign_fields where campaign_id = standalone_neuro.id),
    array['biology', 'neuroscience'], 'specificity does not override a deliberate second placement');

  -- Each dedicated ML tag resolves to the new field while other CS tags keep their field.
  perform t.eq((select array_agg(field_slug order by code) from sciscape_private.campaign_subject_matches(
    '[{"scheme":"arxiv","code":"cs.LG"},{"scheme":"arxiv","code":"stat.ML"},{"scheme":"anzsrc-for-2020","code":"461104"}]'::jsonb)),
    array['machine-learning', 'machine-learning', 'machine-learning'], 'ML classifications do not double-count in CS');
  r_tmp := t.admit('ml-charter', 'ml-owner', jsonb_build_object('title', 'Campaign: Learning on small samples',
    'categories', marker || '[{"scheme":"arxiv","code":"cs.LG"}]'::jsonb));
  perform t.eq((select array_agg(field_slug) from sciscape_private.effective_campaign_fields where campaign_id = r_tmp.id),
    array['machine-learning'], 'a cs.LG campaign appears in the Machine Learning directory');
  r_tmp := t.admit('ml-paper', 'ml-author', jsonb_build_object('title', 'Learning on small samples',
    'categories', '[{"scheme":"arxiv","code":"cs.LG"}]'::jsonb));
  rows := sciscape_worker_v1.search_catalog('{"campaign":"machine-learning","sort":"latest"}');
  perform t.eq(rows #>> '{0,id}', r_tmp.id, 'a cs.LG paper appears in Machine Learning search');
  rows := sciscape_worker_v1.search_catalog('{"campaign":"computer-science","sort":"latest"}');
  perform t.eq(rows, '[]'::jsonb, 'a cs.LG-only paper does not appear in Computer Science search');
  perform t.eq((select array_agg(field_slug order by field_slug) from sciscape_private.campaign_subject_matches(
    '[{"scheme":"arxiv","code":"cs.LG"},{"scheme":"arxiv","code":"cs.PL"}]'::jsonb)),
    array['computer-science', 'machine-learning'], 'another CS tag can still independently add Computer Science');

  r_tmp := t.admit('stat-paper', 'stat-author', jsonb_build_object('title', 'Comparing survey estimators',
    'categories', '[{"scheme":"arxiv","code":"stat.ME"}]'::jsonb));
  rows := sciscape_worker_v1.search_catalog('{"campaign":"mathematics","sort":"latest"}');
  perform t.assert(exists (select 1 from jsonb_array_elements(rows) r where r ->> 'id' = r_tmp.id),
    'statistics papers without a more specific mapping appear in Mathematics search');

  history_charter := t.admit('earthquake-history-charter', 'history-owner', jsonb_build_object('title', 'Campaign: Historical earthquake records',
    'categories', marker || '[{"scheme":"anzsrc-for-2020","code":"4303"},{"scheme":"arxiv","code":"physics.geo-ph"}]'::jsonb));
  perform t.eq((select array_agg(field_slug order by field_slug)
    from sciscape_private.effective_campaign_fields where campaign_id = history_charter.id),
    array['earth-and-environmental-sciences', 'history'], 'History placement preserves an independent geophysics tag');
  r_tmp := t.admit('history-paper', 'history-author', jsonb_build_object('title', 'Historical newspaper records',
    'categories', '[{"scheme":"anzsrc-for-2020","code":"430309"}]'::jsonb));
  perform t.admit('geophysics-paper', 'geophysics-author', jsonb_build_object('title', 'Earthquake magnitude',
    'categories', '[{"scheme":"arxiv","code":"physics.geo-ph"}]'::jsonb));
  history_contribution := t.admit('earthquake-history-contribution', 'contributor',
    jsonb_build_object('title', 'Local accounts of earthquake shaking',
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || history_charter.id))),
    p_target_keys => array['sci:sha256:' || history_charter.id]);
  rows := sciscape_worker_v1.search_catalog('{"campaign":"history","sort":"latest"}');
  perform t.eq(jsonb_array_length(rows), 2, 'History search includes subject matches and campaign contributions');
  perform t.assert(rows @> jsonb_build_array(jsonb_build_object('id', r_tmp.id),
    jsonb_build_object('id', history_contribution.id)), 'History search includes both papers without editorial placement');
  rows := sciscape_worker_v1.search_catalog('{"campaign":"history","contributions_only":true}');
  perform t.eq(jsonb_array_length(rows), 1, 'History contributions exclude subject-only papers');
  perform t.eq(rows #>> '{0,id}', history_contribution.id, 'citation to a subject-tagged campaign is sufficient');
  perform t.eq(sciscape_private.campaign_field_paper_counts() ->> 'history', '2',
    'History counts include both papers without editorial placement');

  -- A more specific subject overrides its catchall, and independent matches still overlap.
  perform t.eq((select array_agg(field_slug) from sciscape_private.campaign_subject_matches(
    '[{"scheme":"arxiv","code":"physics.ao-ph"}]'::jsonb)),
    array['earth-and-environmental-sciences'], 'Earth and environment supersedes the Physics wildcard');
  perform t.eq((select array_agg(field_slug) from sciscape_private.campaign_subject_matches(
    '[{"scheme":"arxiv","code":"astro-ph.EP"}]'::jsonb)),
    array['astronomy'], 'Earth and Planetary Astrophysics defaults to Astronomy');
  perform t.eq((select array_agg(field_slug) from sciscape_private.campaign_subject_matches(
    '[{"scheme":"arxiv","code":"q-bio.PE"}]'::jsonb)),
    array['biology'], 'populations and evolution default to Biology');
  perform t.eq((select array_agg(field_slug order by code) from sciscape_private.campaign_subject_matches(
    '[{"scheme":"anzsrc-for-2020","code":"3103"},{"scheme":"anzsrc-for-2020","code":"3104"},{"scheme":"anzsrc-for-2020","code":"4102"}]'::jsonb)),
    array['biology', 'biology', 'earth-and-environmental-sciences'], 'biological ecology and evolution differ from ecological applications');
  perform t.eq((select array_agg(field_slug order by field_slug) from sciscape_private.campaign_subject_matches(
    '[{"scheme":"arxiv","code":"math.MP"}]'::jsonb)),
    array['mathematics', 'physics'], 'Mathematical Physics intentionally spans two fields');
  perform t.eq((select array_agg(field_slug) from sciscape_private.campaign_subject_matches(
    '[{"scheme":"arxiv","code":"eess.SP"}]'::jsonb)),
    array['engineering'], 'signal processing on its own still appears in Engineering');
  perform t.eq((select array_agg(field_slug order by field_slug) from sciscape_private.campaign_subject_matches(
    '[{"scheme":"arxiv","code":"q-bio.NC"},{"scheme":"arxiv","code":"eess.SY"}]'::jsonb)),
    array['engineering', 'neuroscience'], 'an independent Engineering topic can overlap with Neuroscience');

  r_tmp := t.admit('neuro-ml-methods', 'methods-author', jsonb_build_object('title', 'Learning on imaging studies',
    'categories', '[{"scheme":"arxiv","code":"q-bio.NC"},{"scheme":"arxiv","code":"cs.LG"},
      {"scheme":"arxiv","code":"eess.SP"},{"scheme":"arxiv","code":"eess.IV"}]'::jsonb));
  rows := sciscape_worker_v1.search_catalog('{"campaign":"engineering","sort":"latest"}');
  perform t.eq(rows, '[]'::jsonb, 'methods tags alone do not add Engineering to a paper with other fields');
  rows := sciscape_worker_v1.search_catalog('{"campaign":"neuroscience","sort":"latest"}');
  perform t.assert(exists (select 1 from jsonb_array_elements(rows) r where r ->> 'id' = r_tmp.id),
    'the imaging paper is in Neuroscience');
  rows := sciscape_worker_v1.search_catalog('{"campaign":"machine-learning","sort":"latest"}');
  perform t.assert(exists (select 1 from jsonb_array_elements(rows) r where r ->> 'id' = r_tmp.id),
    'the imaging paper is also in Machine Learning');

  -- Cross-list active campaigns and check distinct leaders and the legacy limit.
  perform sciscape_private.set_campaign_decision('field_placement', 'approve', standalone_neuro.id, 'astronomy', 'Activity fixture', 'test');
  perform sciscape_private.set_campaign_decision('field_placement', 'approve', standalone_neuro.id, 'engineering', 'Activity fixture', 'test');
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'refresh activity after editorial placement');
  fields := sciscape_worker_v1.campaign_field_activity(6) -> 'fields';
  perform t.assert(jsonb_array_length(fields) <= 5, 'activity returns at most five distinct leaders');
  perform t.eq((select count(distinct value ->> 'campaign_id')::integer from jsonb_array_elements(fields)),
    jsonb_array_length(fields), 'cross-listing does not repeat a campaign in activity');
  perform t.eq(fields #>> '{0,slug}', 'neuroscience', 'the most active field still ranks first');
  perform t.eq(sciscape_worker_v1.campaign_field_activity() -> 'fields',
    (select coalesce(jsonb_agg(value order by ordinality), '[]'::jsonb)
       from jsonb_array_elements(fields) with ordinality where ordinality <= 3),
    'the legacy activity call returns the first three distinct leaders');

  wide_root := t.admit('wide-root', 'wide-owner', jsonb_build_object('title', 'Wide root', 'categories', marker));
  wide_target := 'sci:sha256:' || wide_root.id;
  for i in 1..49 loop
    perform t.admit('wide-branch-' || i, 'wide-owner', jsonb_build_object('title', 'Wide branch ' || i,
      'categories', marker, 'citations', jsonb_build_array(jsonb_build_object('target', wide_target))),
      p_target_keys => array[wide_target]);
  end loop;
  info := sciscape_worker_v1.campaign_tree(array[wide_root.id], 1);
  shared_child_id := info #>> '{rows,12,id}';
  frontier_ids := array[info #>> '{rows,23,id}', info #>> '{rows,24,id}'];
  perform sciscape_private.set_campaign_decision('subcampaign_of', 'approve', shared_child_id,
    ready_neuro.id, 'Shared child above only one sibling cap', 'test');
  for i in 1..2 loop
    info := sciscape_worker_v1.campaign_tree((array[wide_root.id, ready_neuro.id])[1:i], 1);
    perform t.eq(
      (select array_agg(r ->> 'id' order by n)
       from jsonb_array_elements(info -> 'rows') with ordinality a(r, n) where r -> 'targets' ? wide_target),
      (select array_agg(r ->> 'id' order by n) from (
        select r, n from sciscape_worker_v1.campaign_catalog('branches', 49,
          (array[wide_target, 'sci:sha256:' || ready_neuro.id])[1:i]) with ordinality a(r, n)
        where r -> 'targets' ? wide_target order by n limit case i when 1 then 48 else 12 end
      ) capped), 'the tree preserves sibling caps and order for ' || i || ' requested parents');
    perform t.eq(info -> 'partial', 'true'::jsonb, 'a capped branch is marked partial');
  end loop;
  perform t.assert(info -> 'rows' @> jsonb_build_array(jsonb_build_object(
      'id', shared_child_id, 'targets', array['sci:sha256:' || ready_neuro.id])),
    'a child over one sibling cap can still appear under the other parent');
  perform t.assert(not (info -> 'rows' @> jsonb_build_array(jsonb_build_object(
      'id', shared_child_id, 'targets', array[wide_target]))),
    'the shared child does not appear under the parent whose cap it exceeds');
  inside_frontier := t.admit('inside-frontier', 'wide-owner', jsonb_build_object('title', 'Last expanded branch',
    'categories', marker, 'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || frontier_ids[1]))),
    p_target_keys => array['sci:sha256:' || frontier_ids[1]]);
  outside_frontier := t.admit('outside-frontier', 'wide-owner', jsonb_build_object('title', 'First skipped branch',
    'categories', marker, 'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || frontier_ids[2]))),
    p_target_keys => array['sci:sha256:' || frontier_ids[2]]);
  info := sciscape_worker_v1.campaign_tree(array[wide_root.id]);
  perform t.assert(info -> 'rows' @> jsonb_build_array(jsonb_build_object('id', inside_frontier.id)),
    'the 24th frontier entry is expanded');
  perform t.assert(not (info -> 'rows' @> jsonb_build_array(jsonb_build_object('id', outside_frontier.id))),
    'the 25th frontier entry is not expanded');

  -- Test append-only audit log cannot be mutated.
  begin
    delete from sciscape_private.campaign_editorial_events;
    raise exception 'expected append-only error';
  exception when object_not_in_prerequisite_state then
    null;
  end;
end $$;
