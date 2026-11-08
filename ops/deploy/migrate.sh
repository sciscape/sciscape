#!/bin/sh
set -eu
: "${PGSERVICE:?Set a protected PostgreSQL service definition for Sciscape}"
: "${SCISCAPE_ENV:?Set test or production explicitly}"
case "$SCISCAPE_ENV" in test|production) ;; *) exit 2 ;; esac
psql -X -v ON_ERROR_STOP=1 <<'SQL'
create table if not exists public.sciscape_migrations(version text primary key, applied_at timestamptz not null default now());
SQL
for migration in supabase/migrations/*.sql; do
  version=$(basename "$migration")
  applied=$(psql -AtX -v ON_ERROR_STOP=1 -c "select count(*) from public.sciscape_migrations where version='$version'")
  if [ "$applied" = 0 ]; then
    (printf 'BEGIN;\n'; cat "$migration"; printf "\nINSERT INTO public.sciscape_migrations(version) VALUES ('%s');\nCOMMIT;\n" "$version") | psql -X -v ON_ERROR_STOP=1
  fi
done
