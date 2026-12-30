create function t.vote(p_pub text, p_key text, p_value integer, p_revision integer, p_claims bigint[] default '{}')
returns jsonb language sql as $$
  select sciscape_private.record_vote(convert_to(jsonb_build_object(
    'schema', 'sciscape-vote/0.1', 'public_key', t.jwk(p_key), 'target', 'sci:sha256:' || p_pub,
    'value', p_value, 'revision', p_revision, 'reason', 'Test reason')::text, 'UTF8'), t.sig(p_key), p_claims)
$$;

do $$
declare
  p t.pub := t.admit('voted-paper', 'author', p_domain => 'author.example');
  c1 bigint := t.add_claim('voter1', 'domain', 'reviewer.example');
  c2 bigint := t.add_claim('voter2', 'domain', 'reviewer.example');
  c3 bigint := t.add_claim('voter3', 'domain', 'other.example');
  c4 bigint := t.add_claim('voter1', 'domain', 'second.example');
  self_claim bigint := t.add_claim('colleague', 'domain', 'author.example');
  r jsonb;
  first_id text;
begin
  r := t.vote(p.id, 'voter1', 1, 1, array[c1, c1]);
  first_id := r ->> 'id';
  perform t.eq(r ->> 'http_status', '201', 'first vote accepted');
  perform t.eq((select upvotes from sciscape_catalog_v1.publications where id = p.id), 1::bigint, 'one domain');
  perform t.eq(t.vote(p.id, 'voter1', 1, 1) ->> 'created', 'false', 'identical retry does not need renewed claim');
  perform t.eq(t.vote(p.id, 'voter1', -1, 1, array[c1]) #>> '{error,code}', 'vote_conflict', 'same revision conflict');
  perform t.vote(p.id, 'voter2', 1, 1, array[c2]);
  perform t.eq((select upvotes from sciscape_catalog_v1.publications where id = p.id), 1::bigint, 'two keys do not amplify domain');
  perform t.vote(p.id, 'voter2', -1, 2, array[c2]);
  perform t.eq((select vote_score from sciscape_catalog_v1.publications where id = p.id), 0::bigint, 'opposing domain keys cancel');
  perform t.vote(p.id, 'voter1', 1, 2, array[c1, c4]);
  perform t.eq((select vote_score from sciscape_catalog_v1.publications where id = p.id), 1::bigint, 'second domain counts once');
  perform t.vote(p.id, 'voter3', -1, 1, array[c3]);
  perform t.eq((select downvotes from sciscape_catalog_v1.publications where id = p.id), 1::bigint, 'other domain downvote');
  perform t.vote(p.id, 'colleague', 1, 1, array[self_claim]);
  perform t.eq((select upvotes from sciscape_catalog_v1.publications where id = p.id), 1::bigint, 'same-domain self-vote excluded');
  perform t.eq(t.vote(p.id, 'voter3', -1, 2, array[c1]) #>> '{error,code}', 'no_qualifying_association', 'cannot borrow claim from other key');
  update sciscape_private.account_claims set expires_at = now() - interval '1 day' where id = c3;
  perform t.eq((select downvotes from sciscape_catalog_v1.publications where id = p.id), 1::bigint, 'ordinary expiry preserves accepted vote');
  perform t.eq(t.vote(p.id, 'voter3', 1, 2, array[c3]) #>> '{error,code}', 'no_qualifying_association', 'expired claim cannot qualify update');
  perform t.eq(t.vote(p.id, 'voter3', 0, 2) ->> 'http_status', '201', 'withdraw without current claim');
  perform t.eq(t.vote(p.id, 'voter3', -1, 1, array[c3]) #>> '{error,code}', 'vote_conflict', 'withdrawal prevents replay');
  perform t.eq((select count(*) from sciscape_private.vote_events where id = first_id), 1::bigint, 'history retained');
  perform sciscape_private.record_revocation(t.revocation('voter1'), t.sig('voter1'));
  perform t.eq((select vote_score from sciscape_catalog_v1.publications where id = p.id), -1::bigint, 'revoked opinions excluded');
  perform t.eq(t.vote(p.id, 'voter1', -1, 3, array[c1]) #>> '{error,code}', 'revoked_key', 'revoked key cannot update');
  perform sciscape_private.record_account_check_failure(t.key_x('voter2'), 'domain', 'reviewer.example');
  perform t.eq((select vote_score from sciscape_catalog_v1.publications where id = p.id), 0::bigint, 'invalidated claim suspends contribution');
  perform sciscape_private.block('key', t.key_x('voter2'), 'test', 'tests');
  perform t.eq((select count(*) from sciscape_catalog_v1.votes where key_x = t.key_x('voter2')), 0::bigint, 'blocked voter hidden');
  perform t.assert(t.denied('anon', 'select * from sciscape_private.vote_events'), 'raw tables private');
  perform t.assert(t.denied('service_role', 'delete from sciscape_private.current_votes'), 'service writes only through contract');
  perform t.assert(t.denied('anon', 'delete from sciscape_catalog_v1.votes'), 'public votes read-only');
  perform sciscape_private.block('publication', p.id, 'test', 'tests');
  perform t.eq((select count(*) from sciscape_catalog_v1.votes where publication_id = p.id), 0::bigint, 'blocked target hides votes');
  perform t.eq((select count(*) from sciscape_catalog_v1.domain_votes where publication_id = p.id), 0::bigint, 'blocked target hides domain totals');
end $$;

-- Public readers can fetch verifiable bytes without privileges on private helpers.
set role anon;
select id, record_base64, signature_base64, reason, review, eligible_domains from sciscape_catalog_v1.votes;
reset role;

-- Names are display metadata from this vote's eligible, retained claims only.
do $$
declare
  p t.pub := t.admit('named-vote-paper', 'named-vote-author');
  r jsonb := sciscape_private.record_account_claim(convert_to((convert_from(
    t.claim('named-voter', 'domain', 'named-reviewer.example'), 'UTF8')::jsonb
    || jsonb_build_object('name', 'Reviewer Name'))::text, 'UTF8'), t.sig('named-voter'));
  c bigint := (r ->> 'claim_id')::bigint;
begin
  perform t.vote(p.id, 'named-voter', 1, 1, array[c]);
  perform t.eq((select publisher_names #>> '{0,name}' from sciscape_catalog_v1.votes where publication_id = p.id),
    'Reviewer Name', 'retained eligible claim supplies display name');
  perform sciscape_private.record_account_check_failure(t.key_x('named-voter'), 'domain', 'named-reviewer.example');
  perform t.eq((select publisher_names from sciscape_catalog_v1.votes where publication_id = p.id),
    '[]'::jsonb, 'invalidated claim cannot supply reviewer name');
end $$;

-- Reusing signed bytes refreshes backend evidence, never the opinion or history.
do $$
declare
  p t.pub := t.admit('retry-paper', 'retry-author');
  c1 bigint := t.add_claim('retry-voter', 'domain', 'first-reviewer.example');
  c2 bigint := t.add_claim('retry-voter', 'domain', 'second-reviewer.example');
  borrowed bigint := t.add_claim('someone-else', 'domain', 'borrowed.example');
  expired bigint := t.add_claim('retry-voter', 'domain', 'expired.example');
  r jsonb;
  original_id text;
  before_claims bigint;
begin
  r := t.vote(p.id, 'retry-voter', 1, 1, array[c1]);
  original_id := r ->> 'id';
  before_claims := (sciscape_private.cache_versions() ->> 'vote_claim_count')::bigint;
  update sciscape_private.account_claims set expires_at = now() - interval '1 day' where id = expired;
  r := t.vote(p.id, 'retry-voter', 1, 1, array[c2, c2, borrowed, expired]);
  perform t.eq(r ->> 'id', original_id, 'retry keeps vote id');
  perform t.eq(r ->> 'created', 'false', 'retry creates no opinion');
  perform t.eq((select count(*) from sciscape_private.vote_events where publication_id = p.id), 1::bigint, 'one event after refresh');
  perform t.eq((select count(*) from sciscape_private.vote_claims where vote_id = original_id), 2::bigint, 'only own current domain evidence attached');
  perform t.eq((select upvotes from sciscape_catalog_v1.publications where id = p.id), 2::bigint, 'new evidence changes score');
  perform t.eq((sciscape_private.cache_versions() ->> 'vote_claim_count')::bigint, before_claims + 1, 'evidence attachment changes cache version');
  perform t.vote(p.id, 'retry-voter', 1, 1, array[c2]);
  perform t.eq((sciscape_private.cache_versions() ->> 'vote_claim_count')::bigint, before_claims + 1, 'duplicate evidence does not change version');
  perform t.vote(p.id, 'retry-voter', 0, 2);
  perform t.eq(t.vote(p.id, 'retry-voter', 1, 1, array[c2]) #>> '{error,code}', 'vote_conflict', 'old retry cannot revive withdrawn opinion');
  perform t.assert(t.denied('anon', format('select sciscape_private.vote_account_hints(%L,%L)', p.id, t.key_x('retry-voter'))), 'recheck hints private');
end $$;

-- Provider namespaces remain distinct even when accounts share a handle and signing key.
do $$
declare
  p t.pub := t.admit('provider-votes', 'provider-author');
  gh bigint := t.add_claim('provider-voter', 'github', 'lab');
  hf bigint := t.add_claim('provider-voter', 'huggingface', 'lab');
  other bigint := t.add_claim('other-provider-voter', 'github', 'lab');
begin
  update sciscape_private.account_claims set provider_checked_at = null where id = gh;
  perform t.eq(t.vote(p.id, 'provider-voter', 1, 1, array[gh]) #>> '{error,code}', 'no_qualifying_association', 'file-only provider claim cannot vote');
  perform t.eq(t.submit(t.make_pub('legacy-provider', 'provider-voter'), p_claims => array[gh]) ->> 'status', 'locations_recorded', 'file-only provider claim cannot admit');
  update sciscape_private.account_claims set provider_checked_at = now() where id = gh;
  perform t.vote(p.id, 'provider-voter', 1, 1, array[gh, hf, gh]);
  perform t.eq((select vote_score from sciscape_catalog_v1.publications where id = p.id), 2::bigint, 'one point per provider account');
  perform t.eq((select eligible_domains from sciscape_catalog_v1.votes where publication_id = p.id), '[]'::jsonb, 'legacy domains exclude providers');
  perform t.eq((select count(*) from sciscape_catalog_v1.domain_votes where publication_id = p.id), 0::bigint, 'no provider rows in domain_votes');
  perform t.eq(sciscape_private.vote_account_hints(p.id, t.key_x('provider-voter')),
    '[{"type":"github","id":"lab"},{"type":"huggingface","id":"lab"}]'::jsonb, 'typed rediscovery hints');
  perform t.vote(p.id, 'other-provider-voter', -1, 1, array[other]);
  perform t.eq((select value from sciscape_catalog_v1.account_votes where publication_id = p.id and account_type = 'github'), 0, 'opposing GitHub keys cancel');
  perform t.add_claim('provider-author', 'huggingface', 'lab');
  perform t.eq((select vote_score from sciscape_catalog_v1.publications where id = p.id), 0::bigint, 'exclude only the author account');
  perform t.eq((select count(*) from sciscape_catalog_v1.account_votes where publication_id = p.id), 1::bigint, 'same handle on GitHub remains eligible');
  perform t.assert(t.denied('anon', 'delete from sciscape_catalog_v1.account_votes'), 'public account votes read-only');
end $$;

-- Listed accounts can vote on their own publications; unlisted authors still cannot.
do $$
declare
  listed t.pub := t.admit('listed-author-paper', 'listed-author', p_domain => 'listed-author.example');
  unlisted t.pub := t.admit('unlisted-author-paper', 'unlisted-author', p_domain => 'unlisted-author.example');
  c1 bigint := (select id from sciscape_private.account_claims where key_x = t.key_x('listed-author') and account_id = 'listed-author.example' order by id desc limit 1);
  c2 bigint := (select id from sciscape_private.account_claims where key_x = t.key_x('unlisted-author') and account_id = 'unlisted-author.example' order by id desc limit 1);
begin
  perform t.vote(listed.id, 'listed-author', 1, 1, array[c1]);
  perform t.vote(unlisted.id, 'unlisted-author', 1, 1, array[c2]);
  perform t.eq((select vote_score from sciscape_catalog_v1.publications where id = listed.id), 0::bigint, 'author vote excluded before listing');
  insert into sciscape_private.author_vote_accounts (account_type, account_id) values ('domain', 'listed-author.example');
  perform sciscape_private.refresh_vote_counts(null);
  perform t.eq((select vote_score from sciscape_catalog_v1.publications where id = listed.id), 1::bigint, 'listed author vote counts once');
  perform t.eq((select vote_score from sciscape_catalog_v1.publications where id = unlisted.id), 0::bigint, 'unlisted author vote still excluded');
  delete from sciscape_private.author_vote_accounts where account_id = 'listed-author.example';
  perform sciscape_private.refresh_vote_counts(null);
  perform t.eq((select vote_score from sciscape_catalog_v1.publications where id = listed.id), 0::bigint, 'removing the listing removes the point');
end $$;
