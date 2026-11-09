-- Run the production bootstrap against local extensions, then emulate a hosted
-- CREATE EXTENSION hook that fails on repeat setup. Only extension names differ.
create schema extensions;
\i :extensions_file

do $$
begin
  if (select count(*) from pg_catalog.pg_extension
      where extname in ('pgcrypto', 'pg_trgm', 'hstore')) <> 3 then
    raise exception 'bootstrap did not install all extensions';
  end if;
end
$$;

create function reject_repeated_extension_setup() returns event_trigger
language plpgsql as $$
begin
  raise exception 'repeated extension setup hook';
end
$$;
create event trigger repeated_extension_setup on ddl_command_end
  when tag in ('CREATE EXTENSION') execute function reject_repeated_extension_setup();

-- Prove IF NOT EXISTS still triggers the failure, even with an installed extension.
do $$
declare
  hook_fired boolean := false;
begin
  begin
    create extension if not exists hstore;
  exception when raise_exception then
    if sqlerrm <> 'repeated extension setup hook' then raise; end if;
    hook_fired := true;
  end;
  if not hook_fired then raise exception 'expected DDL hook to fire'; end if;
end
$$;

-- A repeat deployment must issue no CREATE EXTENSION statement at all.
\i :extensions_file
drop event trigger repeated_extension_setup;
