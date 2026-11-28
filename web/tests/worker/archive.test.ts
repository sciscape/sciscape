import { describe, expect, it } from 'vitest';
import { Harness, ID_A, ID_B, ORIGIN } from '../helpers.ts';

const DAY = '2026-11-09';
const DAY_PATH = `/archive/${DAY}`;

describe('publication archive', () => {
  it('lists dates and links to all pages of a busy date in server-rendered HTML', async () => {
    const h = new Harness();
    h.sb.rpc.publication_archive_days = () => ({ body: [{ day: DAY, count: 11712 }] });
    h.sb.rpc.publication_archive_page = (p) => {
      expect(p.get('day')).toBe(DAY);
      return { body: { pages: 118, papers: [{ id: p.get('page') === '1' ? ID_A : ID_B, title: '<Verified title>' }] } };
    };

    const index = await h.call('/archive');
    expect(index.status).toBe(200);
    expect(index.headers.get('X-Robots-Tag')).toBeNull();
    expect(await index.text()).toContain(`<a href="${DAY_PATH}"><time datetime="${DAY}">November 9, 2026</time>`);

    const first = await h.call(DAY_PATH);
    expect(first.status).toBe(200);
    expect(first.headers.get('X-Robots-Tag')).toBeNull();
    const html = await first.text();
    expect(html).toContain(`<link rel="canonical" href="${ORIGIN}${DAY_PATH}">`);
    expect(html).toContain(`<a href="/p/${ID_A}"><bdi>&lt;Verified title&gt;</bdi></a>`);
    expect(html).toContain(`href="${DAY_PATH}/118" aria-label="Page 118"`);
    expect(html).not.toContain('<script');

    const last = await h.call(`${DAY_PATH}/118`);
    expect(last.status).toBe(200);
    expect(last.headers.get('X-Robots-Tag')).toBeNull();
    const lastHtml = await last.text();
    expect(lastHtml).toContain(`<link rel="canonical" href="${ORIGIN}${DAY_PATH}/118">`);
    expect(lastHtml).toContain(`href="/p/${ID_B}"`);
    expect(lastHtml).toContain(`<a href="${DAY_PATH}">First page for this date</a>`);
    expect(lastHtml).not.toContain('rel="next"');
  });

  it('redirects URL aliases and rejects invalid or missing archive pages', async () => {
    const h = new Harness();
    h.sb.rpc.publication_archive_page = () => ({ body: { pages: 0, papers: [] } });
    const alias = await h.call(`${DAY_PATH}/1/`);
    expect(alias.status).toBe(308);
    expect(alias.headers.get('Location')).toBe(DAY_PATH);
    expect((await h.call('/archive/2026-02-29')).status).toBe(404);
    const empty = await h.call(`${DAY_PATH}/3`);
    expect(empty.status).toBe(404);
    expect(empty.headers.get('X-Robots-Tag')).toBe('noindex');
  });

  it('regenerates pages after moderation changes and fails closed when moderation is unavailable', async () => {
    const h = new Harness();
    let id = ID_A;
    h.sb.rpc.publication_archive_page = () => ({ body: { pages: 1, papers: [{ id, title: 'Paper' }] } });
    expect(await (await h.call(DAY_PATH)).text()).toContain(`/p/${ID_A}`);
    id = ID_B;
    h.sb.rpc.cache_versions = () => ({ body: { moderation_event_id: 2 } });
    const body = await (await h.call(DAY_PATH)).text();
    expect(body).toContain(`/p/${ID_B}`);
    expect(body).not.toContain(`/p/${ID_A}`);
    h.sb.rpc.cache_versions = () => ({ status: 503, body: {} });
    expect((await h.call(DAY_PATH)).status).toBe(503);
  });
});
