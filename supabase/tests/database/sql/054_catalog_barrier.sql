-- sciscape_catalog_v1.publications is a plain view over the catalog_entries
-- security barrier. Caller filters that are not leakproof must still never see
-- blocked or lookup-only publications, however the planner orders the work.

-- A cheap, non-leakproof filter that fails if it is ever shown a hidden value.
create function t.reject_hidden(p_value text) returns boolean
language plpgsql stable cost 0.0001 as $$
begin
  if p_value is not null and exists (select 1 from t.hidden h where strpos(p_value, h.value) > 0) then
    raise exception 'hidden value reached a caller filter: %', p_value;
  end if;
  return true;
end $$;

create table t.hidden (value text primary key);
grant select on t.hidden to anon;

do $$
declare
  shown t.pub := t.admit('barrier-shown', 'barrier-shown-key',
    '{"title":"Shown paper","categories":[{"scheme":"sciscape","code":"campaign"}]}');
  blocked t.pub := t.admit('barrier-blocked', 'barrier-blocked-key',
    jsonb_build_object('title', 'Blocked paper hidden-title-1', 'categories', '[{"scheme":"sciscape","code":"campaign"}]'::jsonb,
      'citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:f' || repeat('0', 63)))),
    p_target_keys => array['sci:sha256:f' || repeat('0', 63)]);
  by_key t.pub := t.admit('barrier-key', 'barrier-blocked-signer',
    '{"title":"Key-blocked paper hidden-title-2","categories":[{"scheme":"sciscape","code":"campaign"}]}');
  lookup t.pub := t.make_pub('barrier-lookup', 'barrier-lookup-key', '{"title":"Lookup-only hidden-title-3"}');
  query text;
begin
  perform t.submit(lookup);
  perform sciscape_private.block('publication', blocked.id, 'test', 'op');
  perform sciscape_private.block('key', by_key.key_x, 'test', 'op');
  insert into t.hidden values (blocked.id), (by_key.id), (lookup.id), ('hidden-title');

  perform t.assert((select reloptions from pg_class where oid = 'sciscape_catalog_v1.catalog_entries'::regclass)
                   @> array['security_barrier=true'], 'catalog_entries is a security barrier');

  set local role anon;
  foreach query in array array[
    'select id from sciscape_catalog_v1.publications where t.reject_hidden(id)',
    'select id from sciscape_catalog_v1.publications where t.reject_hidden(title)',
    'select * from sciscape_catalog_v1.publications where t.reject_hidden(title) order by accepted_at desc, id desc limit 1',
    'select id from sciscape_catalog_v1.publications where t.reject_hidden(categories::text) and t.reject_hidden(id) limit 1',
    'select id from sciscape_catalog_v1.publications where t.reject_hidden(search_text::text)',
    'select id from sciscape_catalog_v1.publications where citing_publications >= 0 and t.reject_hidden(id)',
    'select id from sciscape_catalog_v1.publications where t.reject_hidden(publisher_names::text || id) order by vote_score desc limit 5',
    'select id from sciscape_catalog_v1.publications where t.reject_hidden(id) order by campaign_activity_at desc limit 1']
  loop
    execute 'select length(string_agg(to_jsonb(q)::text, '','')) from (' || query || ') q';
  end loop;
  perform t.eq((select array_agg(id) from sciscape_catalog_v1.publications), array[shown.id],
    'only the visible publication is listed');
  reset role;
end $$;
