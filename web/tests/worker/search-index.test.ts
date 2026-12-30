import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { loadConfig } from '../../src/env.ts';
import { syncSearchModeration } from '../../src/search-control.ts';
import type { SearchDatabase, SearchStatement } from '../../src/search-index.ts';
import { syncSearchIndex } from '../../src/search-sync.ts';
import { catalogRow, Harness, ID_A, ID_B, KEY_X } from '../helpers.ts';

function database() {
  const sqlite = new DatabaseSync(':memory:');
  const migrations = new URL('../../d1/search/', import.meta.url);
  for (const migration of readdirSync(migrations)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    sqlite.exec(readFileSync(new URL(migration, migrations), 'utf8'));
  }
  const prepare = (sql: string): SearchStatement => {
    const query = sqlite.prepare(sql);
    let values: (string | number | null)[] = [];
    const stmt: SearchStatement = {
      bind: (...args) => {
        if (args.some((arg) => typeof arg === 'string' && Buffer.byteLength(arg) > 192 * 1024)) {
          throw new Error('D1 test binding limit exceeded');
        }
        values = args;
        return stmt;
      },
      all: async <T>() => ({ results: query.all(...values) as T[] }),
      first: async <T>() => (query.get(...values) as T | undefined) ?? null,
    };
    return stmt;
  };
  const db: SearchDatabase = {
    prepare,
    withSession: () => ({ prepare }),
    batch: async (statements) => {
      sqlite.exec('BEGIN');
      try {
        const result = [];
        for (const item of statements) result.push(await item.all());
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { db, sqlite };
}

it('syncs SQLite FTS data and serves browser, agent API and the SCI catalog shape with live moderation', async () => {
  const h = new Harness();
  const { db, sqlite } = database();
  h.env.SEARCH_INDEX = db;
  const fixture = [
    { id: ID_A, acceptedAt: '2026-11-07T08:00:00.123456Z', title: 'Gaia observations', abstract: 'One result' },
    { id: ID_B, acceptedAt: '2026-11-07T10:00:00.000001Z', title: 'Another catalog', abstract: 'Includes Gaia' },
  ];
  const sweep = fixture.map(({ id, acceptedAt, title, abstract }) => ({
    id,
    revision: null,
    document: {
      accepted_at: acceptedAt,
      key_x: KEY_X,
      papers_only: true,
      tags: [],
      card: catalogRow(id, { accepted_at: acceptedAt, title, abstract, categories: [{ scheme: 'arxiv', code: 'astro-ph.GA' }] }),
      cited: 2,
      rated: 0,
      discovery_score: -1,
      is_campaign: false,
      targets: [],
      subjects: [],
    },
  }));
  let pending: { id: string; revision: string; document: (typeof sweep)[number]['document'] | null }[] = sweep
    .slice(0, 1)
    .map(({ id, document }) => ({ id, document, revision: '1' }));
  let acked: unknown;
  let blocked: string | null = null;
  let policyVersion = '0';
  const graph = { max_charters: 500, campaigns: [], children: [], fields: [], placements: [] };
  h.sb.functions['search-index-sync'] = ({ url, body, headers }) => {
    expect(headers.get('x-sciscape-gateway-secret')).toBe(h.env.SCISCAPE_GATEWAY_SECRET);
    if (url.searchParams.has('graph')) return { body: graph };
    if (url.searchParams.has('ack')) {
      acked = JSON.parse(body);
      pending = [];
      return { body: { ok: true } };
    }
    return { body: { rows: url.searchParams.has('after') ? sweep : pending, policy_version: policyVersion } };
  };
  h.sb.catalog.publications = (params) => ({
    body: fixture
      .filter(({ id }) => id !== blocked && params.get('id')?.includes(id))
      .map(({ id, title, abstract, acceptedAt }) => catalogRow(id, { title, abstract, accepted_at: acceptedAt })),
  });
  try {
    await syncSearchIndex(db, loadConfig(h.env), h.sb.fetch);
    expect(acked).toEqual([{ id: ID_A, revision: '1' }]);
    sqlite.prepare('UPDATE search_edge_state SET projection_ready = 0').run();

    const page = await h.call('/api/search?q=gaia&limit=1');
    expect(page.status).toBe(200);
    const first = (await page.json()) as { results: { id: string }[]; next_cursor: string };
    expect(first.results.map(({ id }) => id)).toEqual([ID_A]);
    const stale = sqlite.prepare(`INSERT INTO search_documents
      (id, accepted_at, title, keywords, abstract, key_x, papers_only, categories, tags, domains)
      VALUES (?, '2026-11-07T11:00:00.000000Z', 'Gaia stale result', '', '', ?, 1, '[]', '[]', '[]')`);
    for (let i = 0; i < 13; i++) stale.run(`ee${i.toString(16).padStart(62, '0')}`, KEY_X);
    const afterStaleHits = await h.call('/api/search?q=gaia&limit=1');
    expect(await afterStaleHits.json()).toMatchObject({ results: [{ id: ID_A }], next_cursor: first.next_cursor });
    sqlite.prepare("DELETE FROM search_documents WHERE title = 'Gaia stale result'").run();
    const next = await h.call(`/api/search?q=gaia&limit=1&cursor=${first.next_cursor}`);
    expect(await next.json()).toMatchObject({ results: [{ id: ID_B }], next_cursor: null });
    expect(await (await h.call('/?q=gaia')).text()).toContain('Gaia observations');
    expect(await (await h.call('/api/search?q=%22Gaia+observations%22+OR+catalog+-Includes')).json()).toMatchObject({
      results: [{ id: ID_A }],
    });

    const sci = new URLSearchParams({
      select: 'id,title,abstract,public_key,accepted_at',
      search_text: 'plfts(simple).Gaia',
      order: 'accepted_at.desc,id.desc',
      limit: '2',
      categories: 'cs.[{"scheme":"arxiv","code":"astro-ph.GA"}]',
      admission_accounts: 'cs.[{"type":"domain","id":"lab.example"}]',
      'public_key->>x': `eq.${KEY_X}`,
    });
    const cli = async () => (await h.call(`/api/catalog/publications?${sci}`)).json();
    expect(await cli()).toMatchObject([{ id: ID_B }, { id: ID_A }]);
    sci.set('limit', '101');
    expect(await cli()).toMatchObject([{ id: ID_B }, { id: ID_A }]);
    sci.set('or', `(accepted_at.lt.${fixture[1]?.acceptedAt},and(accepted_at.eq.${fixture[1]?.acceptedAt},id.lt.${ID_B}))`);
    expect(await cli()).toMatchObject([{ id: ID_A }]);
    blocked = ID_A;
    expect(await cli()).toEqual([]);
    expect(await (await h.call('/?q=gaia')).text()).not.toContain('Gaia observations');
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(0);

    pending = [{ id: ID_A, revision: '2', document: null }];
    // Simulate a broad policy change and a row no longer present upstream.
    policyVersion = '1';
    sweep.splice(0, 1);
    sqlite
      .prepare(`INSERT INTO search_documents (id, accepted_at, title, keywords, abstract, key_x,
        papers_only,categories,tags,domains)
      SELECT ?, accepted_at,title,keywords,abstract,key_x,papers_only,categories,tags,domains
      FROM search_documents WHERE id = ?`)
      .run('f'.repeat(64), ID_A);
    await syncSearchIndex(db, loadConfig(h.env), h.sb.fetch);
    expect(sqlite.prepare('SELECT id FROM search_documents ORDER BY id').all()).toEqual([{ id: ID_B }]);
    sqlite.prepare('UPDATE search_edge_state SET projection_ready = 0').run();
    sqlite.prepare('UPDATE search_sync SET last_synced_at = 0').run();
    expect((await h.call('/api/search?q=gaia')).status).toBe(503);
    const unavailable = await h.call(`/api/catalog/publications?${sci}`);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ code: 'PGRST000', message: 'Search temporarily unavailable' });
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(0);
  } finally {
    sqlite.close();
  }
});

it('commits a dense seed page in byte-bounded writes before declaring it ready', async () => {
  const h = new Harness();
  const { db, sqlite } = database();
  const dense = Array.from({ length: 100 }, (_, i) => ({
    id: i.toString(16).padStart(64, '0'),
    revision: null,
    document: {
      accepted_at: '2026-11-07T08:00:00.123456Z',
      key_x: KEY_X,
      card: catalogRow(i.toString(16).padStart(64, '0'), { title: 'Dense metadata', abstract: '📚'.repeat(2500) }),
      cited: 0,
      rated: 0,
      discovery_score: -1,
      is_campaign: false,
      targets: [],
      subjects: [],
      papers_only: true,
      tags: [],
    },
  }));
  h.sb.functions['search-index-sync'] = ({ url }) => ({
    body: url.searchParams.has('graph')
      ? { max_charters: 500, campaigns: [], children: [], fields: [], placements: [] }
      : {
          rows: url.searchParams.has('after') ? dense.filter(({ id }) => id > (url.searchParams.get('after') ?? '')).slice(0, 75) : [],
          policy_version: '0',
        },
  });
  try {
    await syncSearchIndex(db, loadConfig(h.env), h.sb.fetch);
    expect(sqlite.prepare('SELECT count(*) AS n FROM search_documents').get()?.n).toBe(100);
    expect(sqlite.prepare('SELECT ready FROM search_sync').get()?.ready).toBe(1);
  } finally {
    sqlite.close();
  }
});

it('serves agent and SCI search without a request to Postgres and enforces the visibility deadline', async () => {
  const h = new Harness();
  const { db, sqlite } = database();
  h.env.SEARCH_INDEX = db;
  const root = 'a0'.repeat(32);
  const child = 'c0'.repeat(32);
  const childKey = 'child-key';
  const linkedField = { slug: 'neuroscience', name: 'Neuroscience', papers: 2, campaign_id: child, campaign_title: 'Child charter' };
  const unlinkedField = { slug: 'machine-learning', name: 'Machine Learning', papers: 3, campaign_id: null, campaign_title: null };
  const base = {
    accepted_at: '2026-11-07T08:00:00.123456Z',
    key_x: KEY_X,
    papers_only: true,
    tags: ['neural'],
    is_campaign: false,
    subjects: [] as { field: string; scheme: string; code: string }[],
  };
  const documents = [
    {
      id: ID_A,
      revision: null,
      document: {
        ...base,
        card: catalogRow(ID_A, { abstract: 'Decoding model', keywords: ['neural'] }),
        cited: 20,
        rated: 1,
        discovery_score: 0,
        targets: [child],
      },
    },
    {
      id: ID_B,
      revision: null,
      document: {
        ...base,
        card: catalogRow(ID_B, { abstract: 'Decoding model', keywords: ['neural'] }),
        cited: 1,
        rated: 5,
        discovery_score: -1,
        targets: [],
        subjects: [
          { field: 'neuroscience', scheme: 'arxiv', code: 'q-bio.NC' },
          { field: 'neuroscience', scheme: 'arxiv', code: 'cs.NE' },
        ],
      },
    },
  ];
  let rules: string[][] = [];
  let observedAt = Date.now() - 10;
  let graphUnavailable = true;
  const extraCampaigns = Array.from({ length: 1100 }, (_, index) => {
    const id = `d${index.toString(16).padStart(63, '0')}`;
    return [id, id, KEY_X, 'Large graph title '.repeat(12)];
  });
  h.sb.functions['search-index-sync'] = ({ url }) => {
    if (url.searchParams.has('moderation')) return { body: { observed_at: observedAt, rules } };
    if (url.searchParams.has('graph')) {
      if (graphUnavailable) return { status: 503, body: {} };
      return {
        body: {
          max_charters: 500,
          campaigns: [[root, root, KEY_X, 'Root charter'], [child, child, childKey, 'Child charter'], ...extraCampaigns],
          activity: { hours: 24, fields: [linkedField], active_fields: [unlinkedField, linkedField] },
          children: [[root, child]],
          fields: [['neuroscience', 'Neuroscience']],
          placements: [['neuroscience', child]],
        },
      };
    }
    return { body: { rows: url.searchParams.has('after') ? documents : [], policy_version: '0' } };
  };
  const search = async (query: string) => (await h.call(`/api/search?${query}`)).json();
  const cli = new URLSearchParams({
    select: 'id,title,abstract,public_key,accepted_at',
    order: 'accepted_at.desc,id.desc',
    limit: '2',
    admission_accounts: 'cs.[{"type":"domain","id":"lab.example"}]',
  });
  try {
    // The previous Worker could finish its own sweep between migration and deployment.
    sqlite.exec('UPDATE search_edge_state SET projection_started = 1');
    sqlite.prepare('UPDATE search_sync SET sweep_after = ?').run(Date.now() + 3600000);
    sqlite
      .prepare(`INSERT INTO search_documents
      (id, accepted_at, title, keywords, abstract, key_x, papers_only, categories, tags, domains)
      VALUES (?, ?, 'Previous index row', '', '', ?, 1, '[]', '[]', '[]')`)
      .run(ID_B, base.accepted_at, KEY_X);
    await syncSearchModeration(db, loadConfig(h.env), h.sb.fetch);
    await syncSearchIndex(db, loadConfig(h.env), h.sb.fetch);
    expect(sqlite.prepare('SELECT count(*) AS n FROM search_documents WHERE card IS NOT NULL').get()?.n).toBe(2);
    expect(sqlite.prepare('SELECT projection_ready FROM search_edge_state').get()?.projection_ready).toBe(0);
    graphUnavailable = false;
    await syncSearchIndex(db, loadConfig(h.env), h.sb.fetch);
    expect(sqlite.prepare('SELECT count(*) AS n FROM search_graph_campaigns').get()?.n).toBe(1102);
    expect(sqlite.prepare("SELECT count(*) AS n FROM search_matches WHERE publication_id = ? AND kind = 'field'").get(ID_B)?.n).toBe(1);
    h.sb.requests.length = 0;
    expect(await search('sort=cited&limit=1')).toMatchObject({ results: [{ id: ID_A }] });
    const ranked = await search('sort=rated&limit=1');
    expect(ranked).toMatchObject({ results: [{ id: ID_A }] });
    expect(await search(`sort=rated&limit=1&cursor=${ranked.next_cursor}`)).toMatchObject({ results: [{ id: ID_B }] });
    sqlite.prepare("INSERT INTO search_blocks VALUES ('revoked', ?)").run('Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY');
    expect(await search('sort=rated&limit=1')).toMatchObject({ results: [{ id: ID_B }] });
    sqlite.prepare("DELETE FROM search_blocks WHERE kind = 'revoked'").run();
    const { next_cursor } = await search('limit=1');
    const cursor = JSON.parse(Buffer.from(next_cursor, 'base64url').toString());
    delete cursor.b;
    const legacyCursor = Buffer.from(JSON.stringify(cursor)).toString('base64url');
    expect(await search(`limit=1&cursor=${legacyCursor}`)).toMatchObject({ results: [{ id: ID_A }] });
    expect(await search(`prefix=${ID_A.slice(0, 55)}`)).toMatchObject({ results: [{ id: ID_A }] });
    expect(await search('account=domain%3Alab.example')).toMatchObject({ results: [{ id: ID_B }, { id: ID_A }] });
    expect(await search(`campaign=${root}&q=neural`)).toMatchObject({
      scope: { canonical_id: root },
      results: [{ id: ID_A, match_reasons: { campaigns: [{ cited_id: child }] } }],
    });
    expect(await search('campaign=neuroscience')).toMatchObject({
      results: [
        {
          id: ID_B,
          match_reasons: {
            subjects: [
              { scheme: 'arxiv', code: 'q-bio.NC' },
              { scheme: 'arxiv', code: 'cs.NE' },
            ],
          },
        },
        { id: ID_A },
      ],
    });
    expect(await search('campaign=neuroscience&contributions_only=1')).toMatchObject({ results: [{ id: ID_A }] });
    expect(await (await h.call(`/api/catalog/publications?${cli}`)).json()).toMatchObject([{ id: ID_B }, { id: ID_A }]);
    cli.delete('admission_accounts');
    expect(await (await h.call(`/api/catalog/publications?${cli}`)).json()).toMatchObject([{ id: ID_B }, { id: ID_A }]);
    expect(await (await h.call('/api/search?campaign=unknown-field')).json()).toMatchObject({ error: { code: 'not_found' } });
    const browser = await h.call('/?q=neural');
    expect(browser.status).toBe(200);
    const html = await browser.text();
    expect(html).toContain('Title bbbb');
    expect(html).toContain('3 papers/day');
    expect(html).toContain('Child charter');
    expect(h.sb.requests).toEqual([]);
    // One remaining legacy row must keep the entire ranked feed on the origin.
    sqlite.prepare('UPDATE search_documents SET discovery_score = NULL WHERE id = ?').run(ID_A);
    expect(await search('sort=rated&limit=1')).toMatchObject({ results: [] });
    expect(h.sb.requests.some((r) => r.url.pathname.endsWith('/search_catalog'))).toBe(true);
    h.sb.requests.length = 0;
    const snapshot = () => sqlite.prepare('SELECT policy_token, policy_observed_at FROM search_edge_state').get();
    const first = snapshot();
    observedAt += 1;
    await syncSearchModeration(db, loadConfig(h.env), h.sb.fetch);
    expect(snapshot()).toEqual({ policy_token: first?.policy_token, policy_observed_at: observedAt });

    rules = [
      ['publication', ID_B],
      ['revoked', childKey],
      ['source_host', 'archive.example'],
    ];
    observedAt += 2;
    await syncSearchModeration(db, loadConfig(h.env), h.sb.fetch);
    rules = [];
    observedAt -= 1;
    await syncSearchModeration(db, loadConfig(h.env), h.sb.fetch);
    h.sb.requests.length = 0;
    expect(await search('')).toMatchObject({ results: [{ id: ID_A, descriptors: [] }] });
    expect(await search(`campaign=${root}&q=neural`)).toMatchObject({ results: [] });
    const moderated = await (await h.call('/?q=neural')).text();
    expect(moderated).toContain('3 papers/day');
    expect(moderated).not.toContain('2 papers/day');
    expect(moderated).not.toContain('Child charter');
    expect(h.sb.requests).toEqual([]);
    sqlite.prepare('UPDATE search_edge_state SET policy_observed_at = ?').run(Date.now() - 300_000);
    expect((await h.call('/api/search?q=neural')).status).toBe(503);
    expect((await h.call(`/api/catalog/publications?${cli}`)).status).toBe(503);
    expect(h.sb.requests).toEqual([]);
  } finally {
    sqlite.close();
  }
});
