-- Access, part 1: schemas and Sciscape roles.
--
-- Supabase provides anon, authenticated, service_role, and authenticator.
-- Sciscape adds sciscape_operator for moderation. Grants, RLS, and default
-- privileges live in 90_access_grants.sql so they apply after all objects exist.

do $$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'sciscape_operator') then
    create role sciscape_operator nologin;
  end if;
end
$$;

create schema sciscape_private;
comment on schema sciscape_private is
  'Stored records and internal functions. Not exposed through PostgREST; service_role and sciscape_operator only.';

create schema sciscape_catalog_v1;
comment on schema sciscape_catalog_v1 is
  'Public read-only catalog views (DESIGN.md "Catalog queries"). Exposed through PostgREST to anon.';

create schema sciscape_worker_v1;
comment on schema sciscape_worker_v1 is
  'Read-only lookup functions used by the Cloudflare Worker through PostgREST. Returns only data that public routes serve.';
