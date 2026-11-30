-- Access contract: roles, grants, RLS, and SECURITY DEFINER hygiene.

-- Catalog-wide invariants (also catch future migrations that forget grants).
do $$
declare
  bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'sciscape_private'
     and (has_function_privilege('anon', p.oid, 'execute')
          or has_function_privilege('authenticated', p.oid, 'execute')
          or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0));
  perform t.assert(bad is null, 'private functions executable by public/anon/authenticated: ' || coalesce(bad, ''));

  select string_agg(c.oid::regclass::text, ', ') into bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'sciscape_private' and c.relkind in ('r', 'v', 'm', 'S')
     and (has_table_privilege('anon', c.oid, 'select,insert,update,delete')
          or has_table_privilege('authenticated', c.oid, 'select,insert,update,delete')
          or has_table_privilege('service_role', c.oid, 'select,insert,update,delete'));
  perform t.assert(bad is null, 'private relations accessible to API roles: ' || coalesce(bad, ''));

  select string_agg(c.oid::regclass::text, ', ') into bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'sciscape_private' and c.relkind = 'r' and not c.relrowsecurity;
  perform t.assert(bad is null, 'private tables without RLS: ' || coalesce(bad, ''));

  select string_agg(p.oid::regprocedure::text, ', ') into bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('sciscape_private', 'sciscape_worker_v1') and p.prosecdef
     and not coalesce(p.proconfig @> array['search_path=""'], false);
  perform t.assert(bad is null, 'SECURITY DEFINER functions without empty search_path: ' || coalesce(bad, ''));

  select string_agg(c.oid::regclass::text, ', ') into bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'sciscape_catalog_v1'
     and c.oid <> 'sciscape_catalog_v1.catalog_entries'::regclass
     and (not has_table_privilege('anon', c.oid, 'select')
          or has_table_privilege('anon', c.oid, 'insert,update,delete,truncate,references,trigger'));
  perform t.assert(bad is null, 'catalog views must be SELECT-only for anon: ' || coalesce(bad, ''));
  perform t.assert(not has_table_privilege('anon', 'sciscape_catalog_v1.catalog_entries', 'select')
                   and not has_table_privilege('authenticated', 'sciscape_catalog_v1.catalog_entries', 'select')
                   and not has_table_privilege('service_role', 'sciscape_catalog_v1.catalog_entries', 'select'),
                   'the internal catalog barrier is not readable by API roles');

  perform t.assert(not has_schema_privilege('anon', 'sciscape_private', 'usage'), 'anon has no private schema usage');
  perform t.assert(not has_schema_privilege('authenticated', 'sciscape_private', 'usage'), 'authenticated has no private schema usage');
  perform t.assert(has_function_privilege('anon', 'sciscape_worker_v1.lookup_sources(text)', 'execute'), 'anon executes worker API');
  perform t.assert(has_function_privilege('service_role', 'sciscape_private.record_submission(uuid,text,bytea,bytea,bytea,text,jsonb,bigint[],bigint[],text[],inet,jsonb)', 'execute'), 'service_role executes record_submission');
  perform t.assert(not has_function_privilege('service_role', 'sciscape_private.block(text,text,text,text)', 'execute'), 'service_role cannot block');
  perform t.assert(has_function_privilege('sciscape_operator', 'sciscape_private.block(text,text,text,text)', 'execute'), 'operator can block');
  perform t.assert(not has_function_privilege('sciscape_operator', 'sciscape_private.record_submission(uuid,text,bytea,bytea,bytea,text,jsonb,bigint[],bigint[],text[],inet,jsonb)', 'execute'), 'operator cannot submit');
end $$;

-- Role-switched behavior.
do $$
declare
  p t.pub := t.admit('priv', 'k-priv');
begin
  -- anon
  perform t.assert(not t.denied('anon', 'select * from sciscape_catalog_v1.publications'), 'anon reads catalog');
  perform t.assert(not t.denied('anon', 'select sciscape_worker_v1.lookup_sources(' || quote_literal(p.id) || ')'), 'anon calls worker API');
  perform t.assert(t.denied('anon', 'select * from sciscape_private.publications'), 'anon cannot read private');
  perform t.assert(t.denied('anon', 'select sciscape_private.lookup_sources(' || quote_literal(p.id) || ')'), 'anon cannot call private');
  perform t.assert(t.denied('anon', 'delete from sciscape_catalog_v1.publications'), 'anon cannot write catalog');
  -- service_role: functions only
  perform t.assert(not t.denied('service_role', 'select t.submit(t.make_pub(''svc'', ''k-svc''))'), 'service_role submits');
  perform t.assert(t.denied('service_role', 'select * from sciscape_private.publications'), 'service_role has no table access');
  perform t.assert(t.denied('service_role', 'select sciscape_private.block(''key'', ' || quote_literal(p.key_x) || ', ''x'', ''svc'')'), 'service_role cannot block');
  -- operator
  perform t.assert(not t.denied('sciscape_operator', 'select sciscape_private.block(''key'', ' || quote_literal(p.key_x) || ', ''x'', ''op'')'), 'operator blocks');
  perform t.assert(not t.denied('sciscape_operator', 'select count(*) from sciscape_private.publications'), 'operator reads private (RLS policy)');
  perform t.assert(t.denied('sciscape_operator', 'insert into sciscape_private.block_events (target_type, target_value, action, reason, operator) values (''key'', ''x'', ''clear'', ''r'', ''o'')'), 'operator cannot bypass functions');
  perform t.assert(t.denied('sciscape_operator', 'select sciscape_private.record_report(' || quote_literal(p.id) || ', ''content'', null, ''x'')'), 'operator not a service');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where id = p.id), 0::bigint, 'operator block effective');

  set local role sciscape_operator;
  perform t.assert(exists (select 1 from sciscape_private.catalog_snapshot_dirty), 'operator can see pending refreshes');
  perform t.assert(exists (select 1 from sciscape_private.catalog_search_vectors where publication_id = p.id),
    'operator can see stored ranking vectors');
  reset role;
end $$;
