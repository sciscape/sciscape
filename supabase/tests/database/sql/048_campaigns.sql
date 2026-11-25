create function t.campaign(p_key text, p_revision int, p_claim bigint, p_refs jsonb default '[]', p_summary text default 'No results yet.', p_status text default 'active')
returns jsonb language sql as $$
  select sciscape_private.record_campaign(convert_to(jsonb_build_object(
    'schema', 'sciscape-campaign/0.1', 'public_key', t.jwk(p_key), 'slug', 'test-question',
    'revision', p_revision, 'title', 'A test campaign', 'question', 'Does it work?',
    'summary', p_summary, 'status', p_status, 'publications', p_refs)::text, 'UTF8'), t.sig(p_key), array[p_claim])
$$;
do $$
declare
  c bigint := t.add_claim('campaign-owner', 'domain', 'campaign.example');
  other bigint := t.add_claim('campaign-other', 'domain', 'other.example');
  paper t.pub := t.admit('campaign-result', 'paper-owner');
  r jsonb;
  v_campaign_id text;
begin
  perform t.eq(t.campaign('campaign-owner', 1, other) #>> '{error,code}', 'no_qualifying_association', 'cannot borrow identity');
  perform t.eq(t.campaign('campaign-owner', 2, c) #>> '{error,code}', 'campaign_conflict', 'first revision must be one');
  r := t.campaign('campaign-owner', 1, c); v_campaign_id := r ->> 'id';
  perform t.eq(r ->> 'http_status', '201', 'new campaign');
  perform t.eq(t.campaign('campaign-owner', 1, c) ->> 'created', 'false', 'exact retry');
  perform t.eq(t.campaign('campaign-owner', 1, c, '[]', 'Conflicting summary') #>> '{error,code}', 'campaign_conflict', 'same revision conflict');
  perform t.eq(t.campaign('campaign-owner', 2, c, jsonb_build_array('sci:sha256:' || repeat('f',64))) #>> '{error,code}', 'invalid_publications', 'unknown result rejected');
  perform t.campaign('campaign-owner', 2, c, jsonb_build_array('sci:sha256:' || paper.id), 'One result found.');
  perform t.eq((select revision from sciscape_catalog_v1.campaigns where id = v_campaign_id), 2, 'latest revision');
  perform t.eq((select publication_count from sciscape_catalog_v1.campaigns where id = v_campaign_id), 1::bigint, 'public result count');
  perform t.eq((select count(*) from sciscape_catalog_v1.campaign_updates where id = v_campaign_id), 2::bigint, 'history retained');
  perform t.eq(t.campaign('campaign-owner', 1, c) ->> 'created', 'false', 'old retry does not move head');
  perform t.eq((select revision from sciscape_catalog_v1.campaigns where id = v_campaign_id), 2, 'head unchanged by old retry');
  perform sciscape_private.block('publication', paper.id, 'test', 'tests');
  perform t.eq((select publication_count from sciscape_catalog_v1.campaigns where id = v_campaign_id), 0::bigint, 'moderated result count removed');
  perform t.eq((select count(*) from sciscape_catalog_v1.campaign_publications where campaign_id = r ->> 'id'), 0::bigint, 'moderated result hidden');
  perform t.campaign('campaign-other', 1, other);
  perform t.eq((select count(*) from sciscape_catalog_v1.campaigns), 2::bigint, 'slug namespaced by owner');
  perform t.campaign('campaign-owner', 3, c, '[]', 'Paused for review.', 'paused');
  perform t.campaign('campaign-owner', 4, c, '[]', 'Completed checks.', 'completed');
  perform t.campaign('campaign-owner', 5, c, '[]', 'Archived.', 'archived');
  perform t.eq((select status from sciscape_catalog_v1.campaigns where id = v_campaign_id), 'archived', 'archival retains detail page');
  perform sciscape_private.block('key', t.key_x('campaign-owner'), 'test', 'tests');
  perform t.eq((select count(*) from sciscape_catalog_v1.campaign_updates where id = v_campaign_id), 0::bigint, 'moderated history hidden');
  perform t.eq(t.campaign('campaign-owner', 6, c) #>> '{error,code}', 'policy_refused', 'blocked owner cannot update');
  perform sciscape_private.record_revocation(t.revocation('campaign-other'), t.sig('campaign-other'));
  perform t.eq(t.campaign('campaign-other', 2, other) #>> '{error,code}', 'revoked_key', 'revoked owner cannot update');
  perform t.eq((select count(*) from sciscape_catalog_v1.campaigns), 0::bigint, 'revoked campaign hidden');
  perform t.assert(t.denied('anon', 'select * from sciscape_private.campaign_events'), 'private records inaccessible');
  perform t.assert(t.denied('service_role', 'delete from sciscape_private.campaign_events'), 'writes require contract');
  perform t.assert(not has_table_privilege('anon', 'sciscape_catalog_v1.campaigns', 'delete'), 'public catalog is read only');
end $$;
set role anon;
select * from sciscape_catalog_v1.campaigns;
select * from sciscape_catalog_v1.campaign_updates;
select * from sciscape_catalog_v1.campaign_publications;
reset role;

-- Tree payloads remain signed history; public evidence IDs honor moderation.
do $$
declare
  c bigint := t.add_claim('tree-owner', 'domain', 'tree.example');
  p t.pub := t.admit('tree-paper', 'tree-paper-owner');
  payload jsonb;
  r jsonb;
  tree_id text;
begin
  payload := jsonb_build_object('schema', 'sciscape-campaign/0.1', 'public_key', t.jwk('tree-owner'),
    'slug', 'tree-example', 'revision', 1, 'title', 'Tree test', 'question', 'Which approach?',
    'summary', 'A scoped finding.', 'main_result', 'One approach has support.', 'status', 'active',
    'publications', jsonb_build_array('sci:sha256:' || p.id),
    'tree', jsonb_build_object('nodes', jsonb_build_array(jsonb_build_object(
      'id', 'root', 'parent', null, 'title', 'Approach', 'scope', 'This experiment only.',
      'status', 'supported', 'result', 'Supported within scope.', 'publications', jsonb_build_array('sci:sha256:' || p.id)))));
  r := sciscape_private.record_campaign(convert_to(payload::text, 'UTF8'), t.sig('tree-owner'), array[c]);
  tree_id := r ->> 'id';
  perform t.eq(r ->> 'http_status', '201', 'tree snapshot accepted');
  perform t.eq((select main_result from sciscape_catalog_v1.campaigns where id = tree_id), 'One approach has support.', 'takeaway visible');
  perform t.eq((select tree from sciscape_catalog_v1.campaigns where id = tree_id), payload -> 'tree', 'tree retained');
  perform t.eq((select publication_ids from sciscape_catalog_v1.campaigns where id = tree_id), jsonb_build_array(p.id), 'visible evidence IDs');
  payload := payload || '{"revision":2,"main_result":"More checks needed."}'::jsonb;
  perform sciscape_private.record_campaign(convert_to(payload::text, 'UTF8'), t.sig('tree-owner'), array[c]);
  perform t.eq((select main_result from sciscape_catalog_v1.campaign_updates where id = tree_id and revision = 1), 'One approach has support.', 'historical takeaway unchanged');
  perform sciscape_private.block('publication', p.id, 'test', 'tests');
  perform t.eq((select publication_ids from sciscape_catalog_v1.campaigns where id = tree_id), '[]'::jsonb, 'hidden paper removed from tree links');
  perform t.eq((select tree from sciscape_catalog_v1.campaign_updates where id = tree_id and revision = 1), payload -> 'tree', 'signed historical tree remains intact');
end $$;
