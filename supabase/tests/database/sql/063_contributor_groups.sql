-- Shared current claims link accounts across keys; names never establish identity.
do $$
declare
  campaign t.pub := t.admit('group-campaign', 'group-campaign-key',
    '{"categories":[{"scheme":"sciscape","code":"campaign"}]}', 'campaign.example');
  target text := 'sci:sha256:' || campaign.id;
  paper_a t.pub;
  paper_b t.pub;
  other_paper t.pub;
  pending t.pub;
  github_claim bigint;
  bridge_claim bigint;
  rows jsonb;
  query jsonb;
  mode text;
  scope text;
begin
  paper_a := t.admit('linked-a', 'key-a', jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', target))),
    'alpha.example', array[target]);
  github_claim := t.add_claim('key-b', 'github', 'beta');
  paper_b := t.make_pub('linked-b', 'key-b', jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', target))));
  perform t.submit(paper_b, p_claims => array[github_claim], p_target_keys => array[target]);
  other_paper := t.admit('other', 'other-key', p_domain => 'other.example');
  perform t.eq((select count(distinct contributor_id) from sciscape_private.contributor_account_groups()
    where account_id in ('alpha.example','beta')), 2::bigint, 'separate accounts start separate');

  bridge_claim := t.add_claim('key-a', 'github', 'beta');
  perform t.eq((select count(distinct contributor_id) from sciscape_private.contributor_account_groups()
    where account_id in ('alpha.example','beta')), 1::bigint, 'shared current key connects website and GitHub across publishing keys');
  perform t.eq((select count(*) from sciscape_private.contributor_search_accounts('github:beta')), 2::bigint,
    'any group member resolves the full group');
  rows := sciscape_worker_v1.catalog_contributors();
  perform t.assert(rows @> '[{"account":{"type":"github","id":"beta"},"contributor":"domain:alpha.example"}]',
    'directory exposes grouping evidence separately from display names');

  foreach scope in array array[null::text, campaign.id] loop
    foreach mode in array array['latest','rated','cited','relevance'] loop
      query := jsonb_strip_nulls(jsonb_build_object('contributor', 'domain:alpha.example', 'sort', mode,
        'campaign', scope, 'q', case when mode = 'relevance' then 'linked' end));
      rows := sciscape_worker_v1.search_catalog(query);
      perform t.eq(jsonb_array_length(rows), 2, 'union includes both keys once for ' || mode || coalesce(scope,''));
      perform t.assert(not rows @> jsonb_build_array(jsonb_build_object('id', other_paper.id)), 'unrelated publisher excluded');
      rows := sciscape_worker_v1.search_catalog(query || jsonb_build_object('after', jsonb_build_object(
        'id', rows #>> '{0,id}', 'accepted_at', rows #>> '{0,accepted_at}', 'count', rows #> '{0,sort_value}')));
      perform t.eq(jsonb_array_length(rows), 1, 'keyset pagination works across all grouped accounts');
    end loop;
  end loop;
  perform t.eq(jsonb_array_length(sciscape_worker_v1.search_catalog('{"account":"domain:alpha.example"}')), 1,
    'existing exact account filter is not expanded');

  -- Cycles and another account on the second key must not duplicate publications.
  perform t.add_claim('key-b', 'domain', 'alpha.example');
  perform t.add_claim('key-b', 'huggingface', 'Gamma');
  perform t.eq((select count(*) from sciscape_private.contributor_search_accounts('huggingface:Gamma')), 3::bigint,
    'transitive and cyclic connections terminate with unique accounts');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.search_catalog('{"contributor":"huggingface:Gamma"}')), 2,
    'transitive group search returns distinct publications');
  update sciscape_private.account_claims set invalidated_at = now()
    where (key_x = paper_b.key_x and account_type = 'domain') or id = bridge_claim;
  perform t.eq((select count(*) from sciscape_private.contributor_search_accounts('domain:alpha.example')), 1::bigint,
    'invalidated links split groups');
  update sciscape_private.account_claims set invalidated_at = null, expires_at = now() - interval '1 day' where id = bridge_claim;
  perform t.eq((select count(*) from sciscape_private.contributor_search_accounts('domain:alpha.example')), 1::bigint,
    'expired link does not reconnect groups');

  -- A key without a public catalog entry cannot connect otherwise unrelated accounts.
  pending := t.make_pub('lookup-only', 'lookup-key');
  perform t.submit(pending);
  perform t.add_claim('lookup-key', 'domain', 'alpha.example');
  perform t.add_claim('lookup-key', 'github', 'beta');
  perform t.eq((select count(*) from sciscape_private.contributor_search_accounts('domain:alpha.example')), 1::bigint,
    'lookup-only connections are excluded');

  update sciscape_private.account_claims set expires_at = now() + interval '1 day' where id = bridge_claim;
  perform sciscape_private.block('publication', paper_a.id, 'test', 'op');
  perform t.eq((select count(*) from sciscape_private.contributor_search_accounts('domain:alpha.example')), 1::bigint,
    'blocked publications cannot supply a connecting key');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.search_catalog('{"contributor":"domain:alpha.example"}')), 0,
    'group search respects publication visibility');
  perform sciscape_private.record_revocation(t.revocation('key-b'), t.sig('revoked'));
  perform t.eq((select count(*) from sciscape_private.contributor_search_accounts('github:beta')), 1::bigint,
    'revocation severs the remaining current links');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.search_catalog('{"contributor":"github:beta"}')), 1,
    'historical admission accounts remain searchable after links expire');
end $$;
