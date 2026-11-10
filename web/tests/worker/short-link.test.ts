import { describe, expect, it } from 'vitest';
import { archiveLabel } from '../../src/shared/ids.ts';
import { Harness, ID_A, ID_B } from '../helpers.ts';

describe('safe publication short links', () => {
  it('returns a 12-character path only for the exact unique match, without caching', async () => {
    const h = new Harness();
    h.sb.rpc.prefix_lookup = () => ({ body: { matches: [{ id: ID_A, state: 'catalog' }], has_more: false } });
    const response = await h.call(`/api/publications/${ID_A}/short-link`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ path: `/p/${ID_A.slice(0, 12)}` });
    expect(h.sb.rpcCalls('prefix_lookup')[0]?.url.searchParams.get('prefix')).toBe(ID_A.slice(0, 12));
  });

  it.each([
    { matches: [], has_more: false },
    { matches: [{ id: ID_B }], has_more: false },
    { matches: [{ id: ID_A }], has_more: true },
    { matches: [{ id: ID_A }, { id: ID_A.slice(0, 12) + 'b'.repeat(52), state: 'lookup_only' }], has_more: false },
  ])('does not shorten an unresolved or ambiguous prefix: %j', async (body) => {
    const h = new Harness();
    h.sb.rpc.prefix_lookup = () => ({ body });
    expect(await (await h.call(`/api/publications/${ID_A}/short-link`)).json()).toEqual({ path: null });
  });

  it('fails closed for malformed upstream data and enforces read-only methods and valid IDs', async () => {
    const h = new Harness();
    h.sb.rpc.prefix_lookup = () => ({ body: { matches: [{ id: ID_A }] } });
    expect((await h.call(`/api/publications/${ID_A}/short-link`)).status).toBe(503);
    expect((await h.call('/api/publications/invalid/short-link')).status).toBe(400);
    expect((await h.call(`/api/publications/${ID_A}/short-link`, { method: 'POST' })).status).toBe(405);
  });

  it('preserves citation pagination when a short URL resolves to a full publication URL', async () => {
    const h = new Harness();
    h.sb.rpc.prefix_lookup = () => ({ body: { matches: [{ id: ID_A }], has_more: false } });
    const query = `?in_after=${ID_B}.0`;
    expect((await h.call(`/p/${ID_A.slice(0, 12)}${query}`)).headers.get('location')).toBe(`/p/${ID_A}${query}`);
  });
});

describe('archive labels', () => {
  it('abbreviates standard GitHub and Hugging Face descriptors', () => {
    expect(archiveLabel('https://raw.githubusercontent.com/lab/repo/main/sci/archive.json')).toBe('github.com/lab/repo');
    expect(archiveLabel('https://huggingface.co/datasets/lab/repo/resolve/main/sci/archive.json')).toBe('huggingface.co/datasets/lab/repo');
    expect(archiveLabel('https://huggingface.co/lab/repo/raw/main/sci/archive.json')).toBe('huggingface.co/lab/repo');
  });
  it.each([
    'https://raw.githubusercontent.com/lab/repo/dev/sci/archive.json',
    'https://huggingface.co/lab/repo/resolve/main/custom.json',
    'https://raw.githubusercontent.com/lab/repo/main/sci/archive.json?ref=other',
    'https://example.org/sci/archive.json',
    'not a URL',
  ])('keeps nonstandard locations explicit: %s', (value) => expect(archiveLabel(value)).toBe(value));
});
