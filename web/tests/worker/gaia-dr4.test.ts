import { describe, expect, it } from 'vitest';
import {
  ALSO_LISTED,
  countdown,
  DR4_CAMPAIGN_ID,
  DR4_RELEASE,
  FEATURED,
  FEATURED_GROUPS,
  groupAnchor,
  mergeFeeds,
  RESULTS,
  RESULTS_SUMMARY,
  sealLabel,
} from '../../src/routes/gaia-dr4.ts';
import { catalogRow, Harness } from '../helpers.ts';

const featuredRow = (index: number) =>
  catalogRow(FEATURED[index]?.id ?? '', { title: `Featured prediction ${index}`, proven_at: '2026-11-13T09:00:00+00:00' });

describe('Gaia DR4 page', () => {
  it('shows featured predictions with plain reasons, seal labels, and a merged list of new predictions', async () => {
    const h = new Harness();
    const cited = catalogRow('a'.repeat(64), {
      title: 'Cited prediction',
      accepted_at: '2026-12-01T20:00:00+00:00',
      proven_at: '2026-12-01T20:00:00+00:00',
    });
    const tagged = catalogRow('b'.repeat(64), {
      title: 'Tagged prediction',
      accepted_at: '2026-12-01T21:00:00+00:00',
      proven_at: '2026-12-01T21:00:00+00:00',
    });
    h.sb.catalog.publications = (p) => {
      expect(p.get('id')).toBe(`in.(${[...FEATURED.map((f) => f.id), ...ALSO_LISTED].join(',')})`);
      return { body: FEATURED.map((_, i) => featuredRow(i)) };
    };
    h.sb.rpc.campaign_branch_papers = (p) => {
      expect(p.get('p_id')).toContain(DR4_CAMPAIGN_ID);
      return { body: { papers: [cited, featuredRow(0)] } };
    };
    h.sb.rpc.search_catalog = (p) => {
      const query = JSON.parse(p.get('p') ?? '{}');
      expect(query.tags).toEqual(['gaia dr4 prediction']);
      expect(query.papers_only).toBe(true);
      return { body: [tagged] };
    };
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    const response = await h.call('/gaia-dr4').finally(() => {
      console.error = original;
    });
    expect(errors).toEqual([]);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=60');
    const body = await response.text();
    expect(body).toContain('<h1>Gaia DR4 is releasing tonight, share your predictions here!</h1>');
    expect(body).toContain('pointing your agents at our <a href="/AGENTS.md">AGENTS.md</a> file');
    expect(body).toContain(`<a href="/p/${DR4_CAMPAIGN_ID}">Gaia campaign</a>`);
    expect(body).toContain('data-dr4-countdown="2026-12-02T11:00:00Z" role="timer" aria-label="Opens in 24 days"');
    expect(body).toContain('<span data-unit="days">24</span>');
    expect(body).toContain('<span data-unit="hours">23</span>');
    expect(body).toContain('<script type="module" src="/assets/gaia-dr4.js');
    expect(body).toContain('href="https://www.cosmos.esa.int/web/gaia/data-release-4"');
    expect(body).toContain('Thank you to the Gaia team');
    expect(body.indexOf('id="what"')).toBeLessThan(body.indexOf('id="predictions"'));
    const phoneNav = body.split('class="dr4-phone-nav"')[1]?.split('</nav>')[0] ?? '';
    for (const group of FEATURED_GROUPS) {
      expect(body).toContain(`class="dr4-group" id="${groupAnchor(group.title)}"`);
      expect(phoneNav).toContain(`href="#${groupAnchor(group.title)}"`);
      expect(body).toContain(`<a class="dr4-sub" href="#${groupAnchor(group.title)}">${group.title}</a>`);
    }
    expect(phoneNav).toContain('href="#all">All papers</a>');
    expect(body).toContain('class="dr4-wobble"');
    expect(body).toContain('ESA/Gaia/DPAC, CC BY 4.0');
    expect(body).toContain('ESA, CC BY-SA 3.0 IGO');
    expect(body).toContain(`<strong>${FEATURED.length + 2} predictions sealed so far</strong>, the first 19 days before the release.`);
    const featured = body.split('id="featured"')[1]?.split('</section>')[0] ?? '';
    for (const [i, f] of FEATURED.entries()) {
      expect(featured).toContain(`>Featured prediction ${i}</a>`);
      expect(featured).toContain(f.why.slice(0, 40).replaceAll('’', '’'));
    }
    for (const group of FEATURED_GROUPS) {
      expect(featured).toContain(`<h3>${group.title}</h3>`);
      expect(featured.indexOf(`<h3>${group.title}</h3>`)).toBeLessThan(featured.indexOf(group.items[0]?.why.slice(0, 30) ?? ''));
    }
    expect(body.split('id="research-launch"')[1]).toContain('written for a strong undergraduate outside astronomy');
    expect(featured).toContain('Sealed 19 days before DR4');
    const all = body.split('id="all"')[1]?.split('</section>')[0] ?? '';
    expect(all.indexOf('>Tagged prediction</a>')).toBeLessThan(all.indexOf('>Cited prediction</a>'));
    expect(all.match(/>Cited prediction<\/a>/g)).toHaveLength(1);
    expect(all).toContain('>Featured prediction 0</a>');
    expect(all).toContain('Sealed 14 h before DR4');
    const prompt = body.split('id="research-launch"')[1] ?? '';
    expect(prompt).toContain(`sci:sha256:${DR4_CAMPAIGN_ID}`);
    expect(prompt).toContain('You are a researcher using SCI. Read https://sciscape.test/AGENTS.md.');
    expect(prompt).toContain('Help me contribute one result to this campaign.');
    expect(prompt).toContain('&quot;Gaia DR4 prediction&quot;');
    expect(prompt).toContain('all earlier Gaia data');
    expect(prompt).toContain('If I already have predictions or results');
    expect(prompt).toContain('Do not change them.');
    expect(body).toContain('data-research-launch');
  });

  it('still renders the explanation when the catalog is unavailable', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({ status: 503, body: { message: 'down' } });
    h.sb.rpc.campaign_branch_papers = () => ({ status: 503, body: { message: 'down' } });
    h.sb.rpc.search_catalog = () => ({ status: 503, body: { message: 'down' } });
    const response = await h.call('/gaia-dr4');
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('id="what"');
    expect(body).toContain('The featured predictions are temporarily unavailable.');
    expect(body).toContain('The list of papers is temporarily unavailable.');
  });

  it('switches to the after-release wording and hides the prompt buttons after DR4 opens', async () => {
    const h = new Harness();
    const deps = h.deps.bind(h);
    h.deps = () => ({ ...deps(), now: () => new Date('2026-12-02T12:00:00Z') });
    const body = await (await h.call('/gaia-dr4')).text();
    expect(body).toContain('<strong>DR4 is open.</strong>');
    expect(body).toContain('<h1>Gaia DR4 is out. Here are the predictions made before it.</h1>');
    expect(body).not.toContain('data-dr4-countdown');
    expect(body).not.toContain('class="dr4-now"');
    expect(body).not.toContain('Copy a prompt for your AI agent');
    const results = body.split('id="results"')[1]?.split('</section>')[0] ?? '';
    expect(body.indexOf('id="what"')).toBeLessThan(body.indexOf('id="results"'));
    expect(body.indexOf('id="results"')).toBeLessThan(body.indexOf('id="predictions"'));
    expect(results).toContain(`${RESULTS_SUMMARY.held} held and ${RESULTS_SUMMARY.missed} missed`);
    for (const r of RESULTS) {
      expect(results).toContain(`<a href="/p/${r.id}">Prediction</a>`);
      if (r.scorecard) expect(results).toContain(`<a href="/p/${r.scorecard}">Scorecard</a>`);
    }
    expect(body).toContain('<a href="#results">First results</a>');
  });

  it('shows no results before the release', async () => {
    const body = await (await new Harness().call('/gaia-dr4')).text();
    expect(body).not.toContain('id="results"');
    expect(body).not.toContain('href="#results"');
  });

  it('redirects /dr4 and rejects other methods', async () => {
    const h = new Harness();
    const redirect = await h.call('/dr4');
    expect(redirect.status).toBe(301);
    expect(redirect.headers.get('Location')).toBe('/gaia-dr4');
    expect((await h.call('/gaia-dr4', { method: 'POST' })).status).toBe(405);
  });

  it('labels signatures relative to the release', () => {
    const release = Date.parse(DR4_RELEASE);
    expect(sealLabel(new Date(release - 30 * 60_000).toISOString())).toBe('Sealed 30 min before DR4');
    expect(sealLabel(new Date(release - 12.4 * 3_600_000).toISOString())).toBe('Sealed 12 h before DR4');
    expect(sealLabel(new Date(release - 20 * 86_400_000).toISOString())).toBe('Sealed 20 days before DR4');
    expect(sealLabel(new Date(release + 60_000).toISOString())).toBe('Signed after DR4 opened');
    expect(sealLabel(null)).toBe('No trusted timestamp yet');
  });

  it('counts down to the release', () => {
    const release = Date.parse(DR4_RELEASE);
    expect(countdown(release - 3 * 86_400_000)).toBe('Opens in 3 days:');
    expect(countdown(release - (8 * 60 + 12) * 60_000)).toBe('Opens in 8 h 12 min:');
    expect(countdown(release - 5 * 60_000)).toBe('Opens in 5 min:');
    expect(countdown(release - 10_000)).toBe('Opening now:');
  });

  it('merges feeds without duplicates and survives one failed source', () => {
    const a = { id: 'a', accepted_at: '2026-12-01T01:00:00Z' };
    const b = { id: 'b', accepted_at: '2026-12-01T02:00:00Z' };
    expect(mergeFeeds([a], [b, a])?.map((r) => r.id)).toEqual(['b', 'a']);
    expect(mergeFeeds(null, [a])?.map((r) => r.id)).toEqual(['a']);
    expect(mergeFeeds(null, null)).toBeNull();
  });

  it('features each paper once, with real 64-character digests', () => {
    expect(new Set(FEATURED.map((f) => f.id)).size).toBe(FEATURED.length);
    for (const f of FEATURED) expect(f.id).toMatch(/^[0-9a-f]{64}$/);
    for (const r of RESULTS) for (const id of [r.id, r.scorecard ?? r.id]) expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(DR4_CAMPAIGN_ID).toMatch(/^[0-9a-f]{64}$/);
  });
});
