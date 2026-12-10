#!/usr/bin/env python3
"""Read-only release checks. Retry propagation without accepting an older Worker."""
import json
import sys
import time
import urllib.request

origin, commit = sys.argv[1:]

def get(path):
    request = urllib.request.Request(origin.rstrip('/') + path, headers={
        'Cache-Control': 'no-cache',
        # Cloudflare rejects Python's generic library User-Agent with error 1010.
        'User-Agent': 'Sciscape-Deploy-Smoke/1.0 (+https://github.com/sciscape/sciscape)',
    })
    with urllib.request.urlopen(request, timeout=20) as response:
        return response.read()

for attempt in range(12):
    try:
        assert json.loads(get('/api/version'))['commit'] == commit, 'Worker version has not propagated'
        assert json.loads(get('/.well-known/sci/index.json'))['schema'] == 'sci-index/0.1', 'Invalid descriptor'
        assert isinstance(json.loads(get('/api/catalog/publications?select=id&limit=1')), list), 'Catalog unavailable'
        home = get('/')
        assert b'<html' in home, 'Home page unavailable'
        assert b'id="homepage-feed-unavailable"' not in home, 'Homepage feed unavailable'
        assert b'<html' in get('/reader'), 'Reader unavailable'
        print('Release checks passed: version, descriptor, database catalog, home, reader.')
        break
    except (AssertionError, OSError, ValueError, KeyError) as error:
        if attempt == 11:
            raise SystemExit(f'Release checks failed: {error}') from error
        print(f'Waiting for release readiness ({attempt + 1}/12).', flush=True)
        time.sleep(10)
