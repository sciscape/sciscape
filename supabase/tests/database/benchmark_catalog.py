"""Compare sequential old catalog reads with original/fixed RPCs over loopback HTTP."""
import datetime
import http.client
import json
import statistics
import sys
import time
import urllib.parse

port, size, repeats = map(int, sys.argv[1:4])
connection = http.client.HTTPConnection('127.0.0.1', port, timeout=60)
columns = ('id,public_key,title,abstract,categories,display,accepted_at,proven_at,'
           'admission_accounts,current_accounts,publisher_names,revoked,descriptors,'
           'citing_publications,upvotes,downvotes')
snapshot = datetime.datetime.now(datetime.timezone.utc).isoformat()


def request(path, params=None, body=None):
    headers = {'Accept-Profile': 'sciscape_catalog_v1'}
    if body is None:
        path += '?' + urllib.parse.urlencode(params)
    else:
        headers.update({'Accept-Profile': 'sciscape_worker_v1',
                        'Content-Profile': 'sciscape_worker_v1', 'Content-Type': 'application/json'})
    connection.request('POST' if body else 'GET', path, json.dumps(body) if body else None, headers)
    response = connection.getresponse()
    data = response.read()
    if response.status != 200:
        raise RuntimeError(f'{response.status}: {data[:500]!r}')
    return json.loads(data)


def page(variant, query, sort):
    if variant != 'old_two_reads':
        rpc = 'search_catalog_original' if variant == 'original_pr41' else 'search_catalog'
        return request('/rpc/' + rpc, body={'p': {'q': query, 'sort': sort, 'asOf': snapshot}})
    column = 'citing_publications_24h' if sort == 'cited24h' else None
    params = {'select': 'id,accepted_at' + (',' + column if column else ''),
              'order': (column + '.desc,' if column else '') + 'accepted_at.desc,id.desc', 'limit': 21}
    if query:
        params['search_text'] = 'plfts(simple).' + query
    candidates = request('/publications', params)
    if not candidates:
        return []
    details = request('/publications', {'select': columns + (',' + column if column else ''),
                      'id': 'in.(' + ','.join(row['id'] for row in candidates) + ')', 'limit': 21})
    by_id = {row['id']: row for row in details}
    return [by_id[row['id']] for row in candidates]


workloads = [('homepage', None, 'latest'), ('selective_newest', 'quantum', 'latest'),
             ('broad_newest', 'neural', 'latest'), ('cited_24h', None, 'cited24h'),
             ('selective_relevance', 'quantum', 'relevance'), ('broad_relevance', 'neural', 'relevance')]
for name, query, sort in workloads:
    variants = ['original_pr41', 'fixed_pr41']
    if sort != 'relevance':
        variants.insert(0, 'old_two_reads')
    timings = {variant: [] for variant in variants}
    expected = None
    for iteration in range(repeats + 1):
        # Alternate execution order so one version does not always warm the others.
        for variant in variants if iteration % 2 == 0 else list(reversed(variants)):
            start = time.perf_counter()
            rows = page(variant, query, sort)
            elapsed = 1000 * (time.perf_counter() - start)
            ids = [row['id'] for row in rows]
            if expected is None:
                expected = ids
            if sort != 'relevance' and ids != expected:
                raise AssertionError(f'{name}: {variant} returned different papers')
            if iteration:
                timings[variant].append(elapsed)
    for variant, times in timings.items():
        print(json.dumps({'size': size, 'workload': name, 'variant': variant, 'samples_ms': times,
                          'median_ms': statistics.median(times), 'max_ms': max(times),
                          'rows': len(expected)}), flush=True)
connection.close()
