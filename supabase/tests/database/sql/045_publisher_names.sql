-- Names come only from current, verified claims; renewal may remove a name.
do $$
declare
  p t.pub := t.admit('named', 'k-named', p_domain => 'lab.example');
  c bytea := t.claim('k-named', 'domain', 'lab.example');
  named bytea;
  r jsonb;
  named_id bigint;
begin
  perform t.eq((select publisher_names from sciscape_catalog_v1.publications where id=p.id), '[]'::jsonb, 'nameless claim remains valid');
  named := convert_to((convert_from(c, 'UTF8')::jsonb || '{"name":"Andrii Zahorodnii","note":"Campaign key"}'::jsonb)::text, 'UTF8');
  r := sciscape_private.record_account_claim(named, t.sig('named'), now() + interval '1 second');
  named_id := (r ->> 'claim_id')::bigint;
  perform t.eq((select publisher_names from sciscape_catalog_v1.publications where id=p.id),
    '[{"account":{"type":"domain","id":"lab.example"},"name":"Andrii Zahorodnii"}]'::jsonb, 'current name exposed beside account');
  perform t.eq((select current_accounts from sciscape_catalog_v1.publications where id=p.id), '[{"type":"domain","id":"lab.example"}]'::jsonb, 'protocol account shape unchanged');
  perform sciscape_private.record_account_claim(c, t.sig('nameless'), now() + interval '2 seconds');
  perform t.eq((select publisher_names from sciscape_catalog_v1.publications where id=p.id), '[]'::jsonb, 'newer nameless claim removes name');
  perform sciscape_private.record_account_claim(named, t.sig('named'), now() + interval '3 seconds');
  update sciscape_private.account_claims set invalidated_at=now() where id=named_id;
  perform t.eq((select publisher_names from sciscape_catalog_v1.publications where id=p.id), '[]'::jsonb, 'invalidated name hidden');
  update sciscape_private.account_claims set invalidated_at=null, expires_at=now() - interval '1 second' where id=named_id;
  perform t.eq((select publisher_names from sciscape_catalog_v1.publications where id=p.id), '[]'::jsonb, 'expired name hidden');
  perform sciscape_private.record_account_claim(named, t.sig('named'), now() + interval '4 seconds');
  update sciscape_private.account_claims set expires_at=now()+interval '1 day' where id=named_id;
  perform sciscape_private.record_revocation(t.revocation('k-named'), t.sig('rev-named'));
  perform t.eq((select publisher_names from sciscape_catalog_v1.publications where id=p.id), '[]'::jsonb, 'revoked name hidden');
  perform t.assert(exists(select 1 from sciscape_private.admission_claims where publication_id=p.id), 'admission evidence preserved');
end $$;

-- A lapsed claim keeps crediting the publication admitted under it.
do $$
declare
  p t.pub := t.admit('kept', 'k-kept', p_domain => 'kept.example');
  c bytea := t.claim('k-kept', 'domain', 'kept.example');
  named bytea := convert_to((convert_from(c, 'UTF8')::jsonb || '{"name":"Kept Name"}'::jsonb)::text, 'UTF8');
  named_id bigint;
begin
  named_id := (sciscape_private.record_account_claim(named, t.sig('kept-named'), now() + interval '1 second') ->> 'claim_id')::bigint;
  insert into sciscape_private.admission_claims (publication_id, claim_id) values (p.id, named_id);
  update sciscape_private.account_claims set expires_at = now() - interval '1 second' where account_id = 'kept.example';
  perform t.eq((select current_accounts from sciscape_catalog_v1.publications where id=p.id), '[]'::jsonb, 'lapsed claim is not current');
  perform t.eq((select publisher_names from sciscape_catalog_v1.publications where id=p.id),
    '[{"account":{"type":"domain","id":"kept.example"},"name":"Kept Name"}]'::jsonb, 'admitted name survives lapse');
  update sciscape_private.account_claims set invalidated_at = now() where id = named_id;
  perform t.eq((select publisher_names from sciscape_catalog_v1.publications where id=p.id), '[]'::jsonb, 'removed claim ends the name');
end $$;

do $$
declare
  c bytea := t.claim('k-proven', 'domain', 'proven.example', now() - interval '1 day');
begin
  perform t.eq(sciscape_private.record_account_claim(c, t.sig('proven')) #>> '{error,code}', 'claim_expired', 'expired claim refused without proof');
  perform t.assert((sciscape_private.record_account_claim(c, t.sig('proven'), now(), now() - interval '2 days') ->> 'ok')::boolean, 'proof before expiry accepts claim');
  perform t.eq(sciscape_private.record_account_claim(c, t.sig('proven-late'), now(), now() - interval '1 hour') #>> '{error,code}', 'claim_expired', 'proof after expiry refused');
end $$;

-- The proof commits with the admission: if it cannot be stored, nothing is admitted.
do $$
declare
  p t.pub := t.make_pub('atomic', 'k-atomic');
  claim bigint := t.add_claim('k-atomic', 'domain', 'atomic.example');
  lock jsonb := sciscape_private.acquire_verification_lock(p.id, 60);
  failed boolean := false;
begin
  begin
    perform sciscape_private.record_submission((lock ->> 'owner_token')::uuid, p.id, p.manifest, p.signature, p.sci_json, '2026-11-07',
      '[{"descriptor":"https://archive.example/.well-known/sci/archive.json","status":"ok"}]'::jsonb,
      array[claim], array[claim], p_proof => '{"proof":"","gen_time":"2026-01-01T00:00:00Z","tsa":"x"}'::jsonb);
  exception when others then
    failed := true;
  end;
  perform t.assert(failed, 'unstorable proof fails the submission');
  perform t.assert(not exists (select 1 from sciscape_private.publications where id = p.id and accepted_at is not null), 'nothing admitted without its proof');
end $$;
