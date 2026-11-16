-- Operator blocks, the single visibility rule, domain patterns, and reports.

create function pg_temp.visible(p_id text) returns boolean language sql as $$
  select exists (select 1 from sciscape_catalog_v1.publications where id = p_id)
$$;

-- Publication block hides everywhere; clearing restores; submissions refused.
do $$
declare
  p t.pub := t.admit('mod-pub', 'k-mod', '{"citations":[{"target":"doi:10.1/x"}]}', p_target_keys => array['doi:10.1/x']);
  r jsonb;
begin
  perform t.assert(pg_temp.visible(p.id), 'visible before block');
  r := sciscape_private.block('publication', upper(p.id), 'test', 'op1');
  perform t.eq((r ->> 'changed')::boolean, true, 'block recorded');
  perform t.eq(r ->> 'target_value', p.id, 'publication id normalized to lowercase');
  r := sciscape_private.block('publication', p.id, 'again', 'op1');
  perform t.eq((r ->> 'changed')::boolean, false, 'repeat block is no-op');

  perform t.assert(not pg_temp.visible(p.id), 'hidden from catalog');
  perform t.eq((select count(*) from sciscape_catalog_v1.citations where source_id = p.id), 0::bigint, 'citations hidden');
  perform t.eq((select count(*) from sciscape_catalog_v1.citation_counts where target_key = 'doi:10.1/x'), 0::bigint, 'counts exclude blocked');
  perform t.refresh_totals();
  perform t.eq((select publications from sciscape_catalog_v1.totals), 0::bigint, 'totals exclude blocked');
  perform t.eq(sciscape_private.publication_page_state(p.id) ->> 'state', 'blocked', 'page 410');
  perform t.eq(sciscape_private.lookup_sources(p.id), '{"descriptors":[]}'::jsonb, 'no sources');
  perform t.eq(sciscape_private.prefix_lookup(left(p.id, 12)) -> 'matches', '[]'::jsonb, 'prefix excludes blocked');
  perform t.eq(sciscape_private.sitemap_shards(), '[]'::jsonb, 'sitemap excludes blocked');
  perform t.eq(sciscape_private.check_request_blocks(p_id => p.id) ->> 'reason', 'publication_blocked', 'pre-check refuses');
  r := t.submit(p, p_target_keys => array['doi:10.1/x']);
  perform t.eq(r ->> 'reason', 'publication_blocked', 'submission refused');
  perform t.eq((r ->> 'http_status')::int, 403, '403');

  -- Unknown but blocked IDs are blocked (reader with explicit archives).
  perform sciscape_private.block('publication', repeat('a', 64), 'pre-emptive', 'op1');
  perform t.eq(sciscape_private.publication_page_state(repeat('a', 64)) ->> 'state', 'blocked', 'unknown blocked id');
  perform t.eq(sciscape_private.publication_page_state(repeat('b', 64)) ->> 'state', 'unknown', 'unknown id');

  r := sciscape_private.clear_block('publication', p.id, 'resolved', 'op2');
  perform t.eq((r ->> 'changed')::boolean, true, 'cleared');
  perform t.assert(pg_temp.visible(p.id), 'visible after clear');
  perform t.eq((select count(*) from sciscape_private.block_events where target_value = p.id), 2::bigint, 'history kept');

  begin
    update sciscape_private.block_events set reason = 'x';
    raise exception 'expected append-only error';
  exception when object_not_in_prerequisite_state then null;
  end;
end $$;

-- Key block hides every publication of the key, including lookup-only ones;
-- survives revocation; clearing restores only if no other block applies.
do $$
declare
  a t.pub := t.admit('key-a', 'k-blocked', p_domain => 'keys.example');
  b t.pub := t.make_pub('key-b', 'k-blocked');
begin
  perform t.submit(b);
  perform sciscape_private.block('key', a.key_x, 'abuse', 'op1');
  perform sciscape_private.block('publication', a.id, 'also', 'op1');
  perform t.assert(not pg_temp.visible(a.id), 'key block hides catalog entry');
  perform t.eq(sciscape_private.publication_page_state(b.id) ->> 'state', 'blocked', 'key block hides lookup-only');
  perform t.eq(sciscape_private.check_request_blocks(p_key_x => a.key_x) ->> 'reason', 'key_blocked', 'key pre-check');
  perform t.eq(t.submit(t.make_pub('key-c', 'k-blocked')) ->> 'reason', 'key_blocked', 'new submission by blocked key refused');

  perform sciscape_private.record_revocation(t.revocation('k-blocked'), t.sig('rev-kb'));
  perform t.eq(sciscape_private.publication_page_state(b.id) ->> 'state', 'blocked', 'revocation does not clear block');

  perform sciscape_private.clear_block('key', a.key_x, 'cleared', 'op1');
  perform t.eq(sciscape_private.publication_page_state(b.id) ->> 'state', 'lookup_only', 'b visible after key clear');
  perform t.assert(not pg_temp.visible(a.id), 'a still hidden by publication block');
  perform sciscape_private.clear_block('publication', a.id, 'cleared', 'op1');
  perform t.assert(pg_temp.visible(a.id), 'a visible when no block applies');
  perform t.eq((select revoked from sciscape_catalog_v1.publications where id = a.id), true, 'operator block distinct from revocation');
end $$;

-- Account block applies to every key with a verified association (history,
-- including expired claims); hints are not evidence.
do $$
declare
  a t.pub := t.admit('acct-a', 'k-acct', p_domain => 'blocked-lab.example');
  other t.pub := t.admit('acct-other', 'k-acct-other', p_domain => 'fine.example');
  r jsonb;
begin
  update sciscape_private.account_claims set expires_at = now() - interval '1 day' where key_x = a.key_x;
  perform sciscape_private.block('account', 'domain:Blocked-Lab.Example', 'abuse', 'op1');
  perform t.assert(not pg_temp.visible(a.id), 'expired association still blocks key');
  perform t.assert(pg_temp.visible(other.id), 'unrelated key visible');
  -- A hint naming a blocked account is refused before verification ...
  perform t.eq(sciscape_private.check_request_blocks(p_account => '{"type":"domain","id":"blocked-lab.example"}') ->> 'reason',
               'account_blocked', 'blocked hint refused');
  -- ... and never becomes an association (no signer block on other key).
  r := sciscape_private.record_account_claim(t.claim('k-acct-other', 'domain', 'blocked-lab.example'), t.sig('h'));
  perform t.eq(r ->> 'reason', 'account_blocked', 'blocked account claim not recorded');
  perform t.assert(pg_temp.visible(other.id), 'rejected hint creates no signer block');

  perform sciscape_private.block('account', 'github:SomeOrg', 'abuse', 'op1');
  perform t.eq((select target_value from sciscape_private.active_blocks where target_type = 'account' and target_value like 'github:%'),
               'github:someorg', 'github ids lowercased');
end $$;

-- Domain pattern: *.toplevel.com matches every subdomain depth, excluding
-- toplevel.com itself and othertoplevel.com.
do $$
declare
  sub t.pub := t.admit('dp-sub', 'k-dp-sub', p_domain => 'a.toplevel.com');
  deep t.pub := t.admit('dp-deep', 'k-dp-deep', p_domain => 'a.b.toplevel.com');
  apex t.pub := t.admit('dp-apex', 'k-dp-apex', p_domain => 'toplevel.com');
  other t.pub := t.admit('dp-other', 'k-dp-other', p_domain => 'othertoplevel.com');
begin
  perform sciscape_private.block('domain_pattern', '*.TopLevel.com', 'pattern', 'op1');
  perform t.assert(not pg_temp.visible(sub.id), 'a.toplevel.com blocked');
  perform t.assert(not pg_temp.visible(deep.id), 'a.b.toplevel.com blocked');
  perform t.assert(pg_temp.visible(apex.id), 'toplevel.com not blocked');
  perform t.assert(pg_temp.visible(other.id), 'othertoplevel.com not blocked');
  perform t.eq(sciscape_private.account_blocked('domain', 'x.toplevel.com'), true, 'pattern blocks new claims');
  perform t.eq(sciscape_private.account_blocked('domain', 'toplevel.com'), false, 'apex claim allowed');
  begin
    perform sciscape_private.block('domain_pattern', 'toplevel.com', 'bad', 'op1');
    raise exception 'expected invalid pattern';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform sciscape_private.block('domain_pattern', '*.*.toplevel.com', 'bad', 'op1');
    raise exception 'expected invalid pattern';
  exception when invalid_parameter_value then null;
  end;
end $$;

-- Source and requester blocks.
do $$
declare
  p t.pub := t.make_pub('src', 'k-src');
  r jsonb;
begin
  perform t.submit(p, array['https://good.example/archive.json', 'https://cdn.bad.example/archive.json', 'https://exact.example/a.json']);
  perform sciscape_private.block('source_host', '*.bad.example', 'malware', 'op1');
  perform sciscape_private.block('source', 'https://exact.example/a.json', 'spam', 'op1');
  perform t.eq(sciscape_private.lookup_sources(p.id), '{"descriptors":["https://good.example/archive.json"]}'::jsonb, 'blocked sources omitted');
  perform t.eq(sciscape_private.check_request_blocks(p_descriptors => array['https://x.bad.example/a.json']) ->> 'reason', 'source_blocked', 'all sources blocked');
  perform t.eq(sciscape_private.check_request_blocks(p_descriptors => array['https://x.bad.example/a.json', 'https://ok.example/a.json']) -> 'allowed_descriptors',
               '["https://ok.example/a.json"]'::jsonb, 'allowed descriptors returned');
  r := t.submit(t.make_pub('src2', 'k-src'), array['https://cdn.bad.example/archive.json']);
  perform t.eq(r ->> 'reason', 'source_blocked', 'submission with only blocked sources refused');

  perform sciscape_private.block('requester', '203.0.113.0/24', 'abuse', 'op1');
  perform t.eq(sciscape_private.check_request_blocks(p_requester_ip => '203.0.113.7') ->> 'reason', 'requester_blocked', 'requester blocked');
  r := t.submit(t.make_pub('src3', 'k-src'), p_ip => '203.0.113.9');
  perform t.eq(r ->> 'reason', 'requester_blocked', 'submission from blocked requester refused');
  perform t.eq((sciscape_private.check_request_blocks(p_requester_ip => '198.51.100.1') ->> 'ok')::boolean, true, 'other requester ok');
end $$;

-- Prefix lookup: catalog + lookup-only, <= 20 matches in hash order, has_more.
do $$
declare
  i int;
  ids text[] := '{}';
  pfx text;
  r jsonb;
  admitted t.pub := t.admit('prefix-catalog', 'k-prefix');
begin
  r := sciscape_private.prefix_lookup(left(admitted.id, 12));
  perform t.eq(r #>> '{matches,0,state}', 'catalog', 'catalog match');
  perform t.eq(r #>> '{matches,0,title}', 'Title prefix-catalog', 'title shown');
  perform t.eq((r ->> 'has_more')::boolean, false, 'no more');
  -- Insert 22 lookup-only rows sharing a 12-char prefix (direct insert, test only).
  insert into sciscape_private.signing_keys (x, public_key) values (t.key_x('k-many'), t.jwk('k-many')) on conflict do nothing;
  for i in 1..22 loop
    insert into sciscape_private.publications (id, key_x, policy_version)
    values ('abcdefabcdef' || lpad(to_hex(i), 52, '0'), t.key_x('k-many'), 'v');
  end loop;
  r := sciscape_private.prefix_lookup('abcdefabcdef');
  perform t.eq(jsonb_array_length(r -> 'matches'), 20, '20 matches');
  perform t.eq((r ->> 'has_more')::boolean, true, 'has_more');
  perform t.eq(r #>> '{matches,0,id}', 'abcdefabcdef' || lpad('1', 52, '0'), 'hash order');
  perform t.eq(r #>> '{matches,0,state}', 'lookup_only', 'lookup-only state');
  perform t.assert(r #> '{matches,0,title}' = 'null'::jsonb, 'no title for lookup-only');
  begin
    perform sciscape_private.prefix_lookup('abc');
    raise exception 'expected short prefix error';
  exception when invalid_parameter_value then null;
  end;
end $$;

-- Reports: durable, combined, mirror reports schedule a recheck only.
do $$
declare
  p t.pub := t.make_pub('reports', 'k-rep');
  r1 jsonb;
  r2 jsonb;
  r3 jsonb;
begin
  perform t.submit(p, array['https://m.example/archive.json']);
  r1 := sciscape_private.record_report(p.id, 'mirror_failure', 'https://m.example/archive.json', 'cors_failed');
  perform t.eq((r1 ->> 'http_status')::int, 202, '202');
  r2 := sciscape_private.record_report(p.id, 'mirror_failure', 'https://m.example/archive.json', 'cors_failed');
  perform t.eq(r2 ->> 'report_id', r1 ->> 'report_id', 'repeat combined');
  perform t.eq((r2 ->> 'combined')::boolean, true, 'combined flag');
  perform t.eq((select report_count from sciscape_private.reports where id = (r1 ->> 'report_id')::uuid), 2, 'count 2');
  perform t.eq((select status from sciscape_private.locations where publication_id = p.id), 'ok', 'report does not disable mirror');
  perform t.eq((select browser_report_reason from sciscape_private.locations where publication_id = p.id), 'cors_failed', 'browser accessibility recorded separately');
  perform t.eq((select count(*) from sciscape_private.jobs where kind = 'source_recheck' and state = 'pending'), 1::bigint, 'recheck scheduled once');

  r3 := sciscape_private.record_report(p.id, 'mirror_failure', 'https://unregistered.example/archive.json', 'fetch_failed');
  perform t.eq((r3 ->> 'http_status')::int, 404, 'unregistered descriptor 404');
  r3 := sciscape_private.record_report(repeat('9', 64), 'content', null, 'Bad');
  perform t.eq((r3 ->> 'http_status')::int, 404, 'unknown publication 404');
  r3 := sciscape_private.record_report(p.id, 'content', null, 'Copyright complaint text');
  perform t.eq((r3 ->> 'ok')::boolean, true, 'content report recorded');
  perform t.eq((sciscape_private.review_report((r3 ->> 'report_id')::uuid, 'resolved', 'no action', 'op1') ->> 'ok')::boolean, true, 'reviewed');
  -- After review, an identical report opens a new case.
  perform t.assert(sciscape_private.record_report(p.id, 'content', null, 'Copyright complaint text') ->> 'report_id' <> r3 ->> 'report_id', 'new case after resolution');
  begin
    perform sciscape_private.record_report(p.id, 'content', null, repeat('x', 2001));
    raise exception 'expected bounded reason';
  exception when check_violation then null;
  end;
end $$;
