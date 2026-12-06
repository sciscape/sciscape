-- Parity tests for Phase 2 materialized caches (active_blocks_cache,
-- vote_counts_cache, citation_counts_cache, effective_campaign_parents_cache,
-- effective_campaign_fields_cache).

do $$
declare
  root t.pub;
  child t.pub;
  paper t.pub;
  voter_claim bigint;
  vote_rec bytea;
  v_live jsonb;
  v_cached jsonb;
begin
  -- Seed a campaign hierarchy and citing paper.
  root := t.admit('mat-root', 'k-mat-root',
    '{"categories":[{"scheme":"sciscape","code":"campaign"},{"scheme":"arxiv","code":"astro-ph.CO"}]}');
  child := t.admit('mat-child', 'k-mat-child',
    jsonb_build_object(
      'categories', jsonb_build_array(jsonb_build_object('scheme', 'sciscape', 'code', 'campaign')),
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || root.id))
    ),
    p_target_keys => array['sci:sha256:' || root.id]);
  paper := t.admit('mat-paper', 'k-mat-paper',
    jsonb_build_object(
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || child.id))
    ),
    p_target_keys => array['sci:sha256:' || child.id]);

  -- Campaign graph caches match live views immediately after admissions.
  select coalesce(jsonb_agg(to_jsonb(r) order by child_id, parent_id), '[]'::jsonb) into v_live
    from sciscape_private.effective_campaign_parents_live r;
  select coalesce(jsonb_agg(to_jsonb(r) order by child_id, parent_id), '[]'::jsonb) into v_cached
    from sciscape_private.effective_campaign_parents_cache r;
  perform t.eq(v_cached, v_live, 'campaign parents cache matches live view');

  select coalesce(jsonb_agg(to_jsonb(r) order by campaign_id, field_slug), '[]'::jsonb) into v_live
    from sciscape_private.effective_campaign_fields_live r;
  select coalesce(jsonb_agg(to_jsonb(r) order by campaign_id, field_slug), '[]'::jsonb) into v_cached
    from sciscape_private.effective_campaign_fields_cache r;
  perform t.eq(v_cached, v_live, 'campaign fields cache matches live view');

  -- Citation counts cache tracks both campaign and paper citations.
  perform t.eq((select citing_publications from sciscape_private.citation_counts_cache where target_id = root.id), 1::bigint, 'root citing_publications');
  perform t.eq((select citing_papers from sciscape_private.citation_counts_cache where target_id = root.id), 0::bigint, 'root citing_papers excludes campaign');
  perform t.eq((select citing_publications from sciscape_private.citation_counts_cache where target_id = child.id), 1::bigint, 'child citing_publications');
  perform t.eq((select citing_papers from sciscape_private.citation_counts_cache where target_id = child.id), 1::bigint, 'child citing_papers counts paper');

  -- Vote counts cache stays in sync across vote, claim invalidation, and block.
  voter_claim := t.add_claim('k-mat-voter', 'domain', 'voter.example');
  vote_rec := convert_to(jsonb_build_object(
    'schema', 'sciscape-vote/0.1',
    'public_key', jsonb_build_object('kty', 'OKP', 'crv', 'Ed25519', 'x', t.key_x('k-mat-voter')),
    'target', 'sci:sha256:' || paper.id,
    'value', 1,
    'revision', 1
  )::text, 'UTF8');
  perform sciscape_private.record_vote(vote_rec, t.sig('mat-vote'), array[voter_claim]);
  perform t.eq((select vote_score from sciscape_private.vote_counts_cache where publication_id = paper.id), 1::bigint, 'vote_counts_cache tracks upvote');

  -- Invalidating voter claim clears vote_counts_cache entry.
  perform sciscape_private.record_account_check_failure(t.key_x('k-mat-voter'), 'domain', 'voter.example');
  perform t.assert(not exists (select 1 from sciscape_private.vote_counts_cache where publication_id = paper.id), 'invalidated claim clears vote_counts_cache');

  -- Blocking and clearing updates active_blocks_cache, citation_counts_cache, and campaign graph atomically.
  perform sciscape_private.block('publication', child.id, 'test', 'op');
  perform t.assert(exists (select 1 from sciscape_private.active_blocks_cache where target_type = 'publication' and target_value = child.id), 'active_blocks_cache records block');
  perform t.assert(not exists (select 1 from sciscape_private.citation_counts_cache where target_id = root.id), 'blocking child removes its citation from root count');
  perform t.assert(not exists (select 1 from sciscape_private.effective_campaign_parents_cache where child_id = child.id), 'blocking child removes it from campaign parents cache');

  perform sciscape_private.clear_block('publication', child.id, 'restored', 'op');
  perform t.assert(not exists (select 1 from sciscape_private.active_blocks_cache where target_type = 'publication' and target_value = child.id), 'clear_block removes active_blocks_cache row');
  perform t.eq((select citing_publications from sciscape_private.citation_counts_cache where target_id = root.id), 1::bigint, 'clearing block restores citation count');
  perform t.assert(exists (select 1 from sciscape_private.effective_campaign_parents_cache where child_id = child.id and parent_id = root.id), 'clearing block restores campaign parent');
end $$;
