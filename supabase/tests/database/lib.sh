#!/usr/bin/env bash
# Shared helpers: throwaway PostgreSQL cluster with Supabase-like roles.
# Source this file; it defines functions and exports PG* variables.
# shellcheck disable=SC2034

set -euo pipefail

SCISCAPE_DB_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCISCAPE_SUPABASE_DIR="$(cd "${SCISCAPE_DB_LIB_DIR}/../.." && pwd)"

# Locate PostgreSQL binaries (Homebrew postgresql@17 by default).
pg_bin() {
  local name="$1"
  if [[ -n "${PG_BIN_DIR:-}" && -x "${PG_BIN_DIR}/${name}" ]]; then
    printf '%s\n' "${PG_BIN_DIR}/${name}"
  elif command -v "${name}" >/dev/null 2>&1; then
    command -v "${name}"
  elif [[ -x "/opt/homebrew/bin/${name}" ]]; then
    printf '%s\n' "/opt/homebrew/bin/${name}"
  else
    echo "missing PostgreSQL binary: ${name}" >&2
    return 1
  fi
}

free_port() {
  python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()'
}

# cluster_start DIR: initdb + start on a random port. Exports PGHOST/PGPORT/PGUSER.
cluster_start() {
  local dir="$1"
  mkdir -p "${dir}"
  CLUSTER_DIR="${dir}"
  PGPORT="$(free_port)"
  PGHOST="127.0.0.1"
  PGUSER="postgres"
  export PGHOST PGPORT PGUSER CLUSTER_DIR
  "$(pg_bin initdb)" -D "${dir}/data" -U postgres --auth=trust --encoding=UTF8 --locale=C.UTF-8 >"${dir}/initdb.log" 2>&1 \
    || "$(pg_bin initdb)" -D "${dir}/data" -U postgres --auth=trust --encoding=UTF8 --no-locale >"${dir}/initdb.log" 2>&1
  "$(pg_bin pg_ctl)" -D "${dir}/data" -l "${dir}/postgres.log" -w \
    -o "-p ${PGPORT} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off" \
    start >/dev/null
  psql_q postgres -c "select 1" >/dev/null
  create_supabase_roles
}

cluster_stop() {
  if [[ -n "${CLUSTER_DIR:-}" && -d "${CLUSTER_DIR}/data" ]]; then
    "$(pg_bin pg_ctl)" -D "${CLUSTER_DIR}/data" -m immediate stop >/dev/null 2>&1 || true
  fi
}

# psql_q DB [psql args...]
psql_q() {
  local db="$1"
  shift
  "$(pg_bin psql)" -X -q -v ON_ERROR_STOP=1 -d "${db}" "$@"
}

# Cluster-wide roles as on Supabase.
create_supabase_roles() {
  psql_q postgres <<'SQL'
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create role authenticator login noinherit password 'authenticator';
grant anon, authenticated, service_role to authenticator;
SQL
}

# Per-database setup as on a Supabase project, plus hostile defaults that
# grant everything to API roles, so migrations must revoke explicitly.
prepare_database() {
  local db="$1"
  "$(pg_bin createdb)" "${db}"
  psql_q "${db}" <<'SQL'
alter default privileges for role postgres grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres grant all on functions to anon, authenticated, service_role;
alter default privileges for role postgres grant all on sequences to anon, authenticated, service_role;
create schema supabase_migrations;
create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
SQL
}

# apply_migrations DB [DIR]: apply each migration in its own transaction and
# record it the way the Supabase CLI does.
apply_migrations() {
  local db="$1"
  local dir="${2:-${SCISCAPE_SUPABASE_DIR}/migrations}"
  local file base version name
  for file in "${dir}"/*.sql; do
    base="$(basename "${file}" .sql)"
    version="${base%%_*}"
    name="${base#*_}"
    psql_q "${db}" -1 -f "${file}"
    psql_q "${db}" -v version="${version}" -v name="${name}" <<'SQL'
insert into supabase_migrations.schema_migrations (version, name) values (:'version', :'name');
SQL
  done
}

# apply_schemas DB: apply supabase/schemas/*.sql in file-name order.
apply_schemas() {
  local db="$1"
  local file
  for file in "${SCISCAPE_SUPABASE_DIR}"/schemas/*.sql; do
    psql_q "${db}" -1 -f "${file}"
  done
}

# schema_drift_check: migrations and schemas/*.sql must produce the same
# catalog. Applies each to a fresh database and diffs pg_dump --schema-only.
schema_drift_check() {
  local workdir="$1"
  prepare_database drift_migrations
  apply_migrations drift_migrations
  prepare_database drift_schemas
  apply_schemas drift_schemas
  local db
  for db in drift_migrations drift_schemas; do
    "$(pg_bin pg_dump)" --schema-only --exclude-schema=supabase_migrations -d "${db}" \
      | grep -v -E '^(-- Dumped|\\restrict|\\unrestrict)' >"${workdir}/${db}.sql"
    psql_q "${db}" -At -c "select key || '=' || value::text from sciscape_private.settings order by key" \
      >>"${workdir}/${db}.sql"
  done
  if ! diff -u "${workdir}/drift_migrations.sql" "${workdir}/drift_schemas.sql" >"${workdir}/drift.diff"; then
    echo "schema drift between supabase/migrations and supabase/schemas:" >&2
    head -100 "${workdir}/drift.diff" >&2
    return 1
  fi
  "$(pg_bin dropdb)" drift_migrations
  "$(pg_bin dropdb)" drift_schemas
}
