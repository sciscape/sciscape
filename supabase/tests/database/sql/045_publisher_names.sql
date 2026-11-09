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
