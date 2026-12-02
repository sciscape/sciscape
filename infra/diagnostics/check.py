#!/usr/bin/env python3
"""Bounded production probes; never print credentials, query text or HTTP bodies."""

import json
import os
import re
import subprocess
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone


# Aggregate metadata only. No table scans, EXPLAIN ANALYZE, locks or cancellation.
SQL = """
BEGIN READ ONLY;
SELECT json_build_object(
  'database_connected', true,
  'max_connections', current_setting('max_connections')::int,
  'sampled_at', now(),
  'server_started_at', pg_postmaster_start_time());
SELECT json_build_object('activity', coalesce(json_agg(s), '[]'::json)) FROM (
  SELECT backend_type, state, wait_event_type, wait_event, count(*) AS connections,
    max(extract(epoch FROM now() - xact_start))::bigint AS oldest_transaction_seconds
  FROM pg_stat_activity WHERE pid <> pg_backend_pid()
  GROUP BY backend_type, state, wait_event_type, wait_event
) s;
SELECT json_build_object('ungranted_locks', count(*))
  FROM pg_locks WHERE NOT granted;
SELECT json_build_object('database_counters', row_to_json(s)) FROM (
  SELECT numbackends, xact_commit, xact_rollback, blks_read, blks_hit,
    temp_files, temp_bytes, deadlocks, stats_reset
  FROM pg_stat_database WHERE datname = current_database()
) s;
ROLLBACK;
"""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def probe(label, url, headers=None):
    started = time.monotonic()
    request = urllib.request.Request(url, headers={
        'User-Agent': 'Sciscape-Production-Diagnostics/1.0',
        **(headers or {}),
    })
    result = {'probe': label}
    try:
        # Do not forward the anon key through a redirect or print any response body.
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=15) as response:
            result['http_status'] = response.status
    except urllib.error.HTTPError as error:
        result['http_status'] = error.code
        error.close()
    except (OSError, ValueError):
        result['error'] = 'connection_failed_or_timed_out'
    result['seconds'] = round(time.monotonic() - started, 3)
    return result


def database_sample(env):
    started = time.monotonic()
    # Do not inherit unrelated database settings or expose the password in argv.
    child_env = {'PATH': env.get('PATH', '/usr/bin:/bin'),
                 'PGHOST': env['SUPABASE_DB_HOST'], 'PGPORT': '5432',
                 'PGUSER': 'postgres.' + env['SUPABASE_PROJECT_REF'],
                 'PGDATABASE': 'postgres', 'PGPASSWORD': env['SUPABASE_DB_PASSWORD'],
                 'PGSSLMODE': 'require', 'PGCONNECT_TIMEOUT': '8',
                 'PGAPPNAME': 'sciscape-read-only-diagnostics',
                 'PGOPTIONS': '-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000'}
    try:
        result = subprocess.run(
            ['psql', '-X', '-qAt', '-0', '-v', 'ON_ERROR_STOP=1'], input=SQL,
            env=child_env, capture_output=True, text=True, timeout=18,
        )
        if result.returncode != 0:
            # Driver errors can contain connection details; report only fixed categories.
            error = result.stderr.lower()
            category = ('authentication_failed' if 'password authentication failed' in error
                        else 'too_many_connections' if any(s in error for s in (
                            'too many clients', 'too many connections', 'remaining connection slots'))
                        else 'database_probe_failed')
            return {'probe': 'database', 'error': category}
        records = [json.loads(record) for record in result.stdout.split('\0') if record.strip()]
        return {'probe': 'database', 'seconds': round(time.monotonic() - started, 3),
                'records': records}
    except subprocess.TimeoutExpired:
        return {'probe': 'database', 'error': 'connection_or_query_timed_out'}
    except (OSError, ValueError):
        return {'probe': 'database', 'error': 'client_or_output_error'}


def main():
    env = os.environ
    required = ('SUPABASE_PROJECT_REF', 'SUPABASE_DB_HOST',
                'SUPABASE_DB_PASSWORD', 'SUPABASE_ANON_KEY')
    if any(not env.get(key) for key in required):
        raise SystemExit('Missing required production configuration (values withheld).')
    ref = env['SUPABASE_PROJECT_REF']
    if not re.fullmatch(r'[a-z]{20}', ref) or not re.fullmatch(
            r'[a-z0-9-]+(?:\.[a-z0-9-]+)*\.pooler\.supabase\.com', env['SUPABASE_DB_HOST']):
        raise SystemExit('Unexpected production project or pooler hostname.')
    print(json.dumps({'started_at': datetime.now(timezone.utc).isoformat()}), flush=True)
    # Sample twice so counter changes can distinguish idle from active work.
    for sample in range(2):
        if sample:
            time.sleep(5)
        print(json.dumps(database_sample(env)), flush=True)
    base = f'https://{ref}.supabase.co'
    auth = {'apikey': env['SUPABASE_ANON_KEY']}
    for label, url, headers in (
        ('supabase_auth_health', base + '/auth/v1/health', auth),
        ('supabase_catalog_empty', base + '/rest/v1/publications?select=id&limit=0',
         {**auth, 'Accept-Profile': 'sciscape_catalog_v1'}),
        ('worker_version', 'https://sciscape.io/api/version', {}),
        ('worker_catalog_empty', 'https://sciscape.io/api/catalog/publications?select=id&limit=0', {}),
        ('homepage', 'https://sciscape.io/', {}),
    ):
        print(json.dumps(probe(label, url, headers)), flush=True)
    print('Probe failures are diagnostic results, not a recovery. No changes were made.')


if __name__ == '__main__':
    main()
