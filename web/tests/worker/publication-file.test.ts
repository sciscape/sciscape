import { describe, expect, it } from 'vitest';
import { catalogRow, DEFAULT_VERSIONS, Harness, ID_A, ORIGIN } from '../helpers.ts';

const manuscript = '# Full paper\n\n## Proof\nFor every n, the following induction applies.\n\n[Appendix](files/proof.lean)\n';
function setup() {
  const h = new Harness();
  h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
  h.sb.catalog.publications = () => ({ body: [catalogRow(ID_A)] });
  h.sb.functions['read-publication'] = (r) => {
    expect(r.method).toBe('POST');
    expect(r.headers.get('X-Sciscape-Gateway-Secret')).toBe(h.env.SCISCAPE_GATEWAY_SECRET);
    expect(r.headers.get('Cookie')).toBeNull();
    expect(JSON.parse(r.body)).toEqual({ id: ID_A, path: 'README.md' });
    return { raw: manuscript, headers: { 'Content-Type': 'application/octet-stream' } };
  };
  return h;
}

describe('publication files without JavaScript', () => {
  it('serves full Markdown without scripts and exposes it from publication and PDF pages', async () => {
    const h = setup();
    for (const route of [`/p/${ID_A}`, `/pdf/${ID_A}`]) {
      const body = await (await h.call(route)).text();
      expect(body).toContain(`href="/p/${ID_A}/README.md"`);
      expect(body).toContain('rel="alternate" type="text/markdown"');
    }
    const response = await h.call(`/p/${ID_A}/README.md`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await response.text()).toBe(manuscript);
    expect((await h.call(`/p/${ID_A}/README.md`)).headers.get('X-Sciscape-Cache')).toBe('hit');
    const head = await h.call(`/p/${ID_A}/README.md`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    expect(h.sb.requests.filter((r) => r.url.pathname.endsWith('/read-publication'))).toHaveLength(1);
  });

  it('resolves short IDs before serving text so relative proof links have a stable base', async () => {
    const h = setup();
    h.sb.rpc.prefix_lookup = () => ({ body: { matches: [{ id: ID_A }], has_more: false } });
    const response = await h.call(`/p/${ID_A.slice(0, 12)}/README.md`);
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`/p/${ID_A}/README.md`);
    expect(new URL('files/proof.lean', `${ORIGIN}${response.headers.get('Location')}`).pathname).toBe(`/p/${ID_A}/files/proof.lean`);
  });

  it.each([
    ['files/proof.lean', 'text/plain; charset=utf-8'],
    ['files/paper.pdf', 'application/pdf'],
    ['files/page.html', 'application/octet-stream'],
    ['files/figure.svg', 'application/octet-stream'],
  ])('serves %s without executing it', async (path, type) => {
    const h = setup();
    h.sb.functions['read-publication'] = (r) => {
      expect(JSON.parse(r.body).path).toBe(path);
      return { raw: 'file bytes', headers: { 'Content-Type': 'application/octet-stream' } };
    };
    const res = await h.call(`/p/${ID_A}/${path}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe(type);
    expect(res.headers.get('Content-Security-Policy')).toContain('sandbox');
    if (type !== 'text/plain; charset=utf-8') expect(res.headers.get('Content-Disposition')).toContain('attachment');
  });

  it('honors new moderation on cached files and never serves them when state is unavailable', async () => {
    const h = setup();
    expect((await h.call(`/p/${ID_A}/README.md`)).status).toBe(200);
    h.sb.rpc.cache_versions = () => ({ body: { ...DEFAULT_VERSIONS, moderation_event_id: 2 } });
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'blocked' } });
    expect((await h.call(`/p/${ID_A}/README.md`)).status).toBe(410);
    h.sb.rpc.publication_page_state = () => ({ status: 500 });
    expect((await h.call(`/p/${ID_A}/README.md`)).status).toBe(503);
  });

  it.each([404, 410, 413, 500, 302])('does not cache or expose upstream error details (%s)', async (status) => {
    const h = setup();
    h.sb.functions['read-publication'] = () => ({ status, body: { error: 'internal details' } });
    const res = await h.call(`/p/${ID_A}/README.md`);
    expect(res.status).toBe(status < 500 && status !== 302 ? status : 503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.text()).not.toContain('internal details');
    expect(h.cache.store.size).toBe(0);
  });

  it('rejects invalid paths and does not forward caller archive URLs', async () => {
    const h = setup();
    for (const path of ['secret.txt', 'files/%2e%2e%2fREADME.md', 'files/%00x', 'files/%ZZ']) {
      expect((await h.call(`/p/${ID_A}/${path}`)).status).toBe(400);
    }
    expect(h.sb.requests).toHaveLength(0);
    expect((await h.call(`/p/${ID_A}/README.md`, { method: 'POST' })).status).toBe(405);
    expect((await h.call(`/p/${ID_A}/README.md`, { method: 'OPTIONS' })).status).toBe(204);
    expect((await h.call(`/p/${ID_A}/README.md?archive=https://evil.example`)).status).toBe(200);
  });
});
