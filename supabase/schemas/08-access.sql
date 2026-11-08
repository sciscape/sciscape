-- No private records or mutation RPCs are exposed to anon/authenticated.
revoke all on all tables in schema sciscape_private from public;
revoke execute on all functions in schema sciscape_private from public;
alter default privileges in schema sciscape_private revoke execute on functions from public;
alter default privileges in schema sciscape_private revoke all on tables from public;
grant usage on schema sciscape_catalog_v1 to anon,authenticated;
grant select on all tables in schema sciscape_catalog_v1 to anon,authenticated;
revoke all on schema sciscape_private from anon,authenticated;
revoke all on all tables in schema sciscape_private from anon,authenticated;
revoke execute on all functions in schema sciscape_private from anon,authenticated;
-- Direct table access is defense-in-depth protected even if a future grant is accidental.
do $$ declare t record; begin
 for t in select tablename from pg_tables where schemaname='sciscape_private' loop
 execute format('alter table sciscape_private.%I enable row level security',t.tablename);
 end loop;
end $$;

-- Public views need only this predicate, not private table privileges.
grant execute on function sciscape_private.blocked(text,text) to anon,authenticated;
