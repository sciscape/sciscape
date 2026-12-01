/** Gaia DR4 predictions: a plain-language landing page for predictions signed before the release. */
import type { Config, Deps } from '../env.ts';
import { launchResearchButton, launchResearchDialog } from '../html/contribution.ts';
import { BRAND, html, type SafeHtml } from '../html/html.ts';
import { page } from '../html/layout.ts';
import { renderRow } from '../html/publication-row.ts';
import { htmlResponse } from '../http.ts';
import { publicationPath } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';

/** ESA: the Gaia archive re-opens with DR4 on 2 December 2026 at 12:00 CET. */
export const DR4_RELEASE = '2026-12-02T11:00:00Z';
/** Campaign charter that predictions cite. */
export const DR4_CAMPAIGN_ID = '404569e9df5db33b9681c056a30018f329e3057fc59031338e0c651275f1444e';
/** Keyword that also lists a prediction on this page (matched after normalizeTag: trimmed, lower case). */
export const DR4_KEYWORD = 'Gaia DR4 prediction';
const DR4_TAG = 'gaia dr4 prediction';
const FEED_LIMIT = 50;
const COLUMNS =
  'id,public_key,title,abstract,categories,keywords,display,accepted_at,proven_at,admission_accounts,current_accounts,publisher_names,revoked,descriptors,citing_publications,upvotes,downvotes';

/** Hand-picked predictions, each with a plain-language reason to read it. */
export const FEATURED: { id: string; label: string; why: string }[] = [
  {
    id: 'ff74bc49dab22909b005322bc28c89d1573b23a2c60143088113fc77a3c9d30a',
    label: 'Black holes',
    why: 'Of 98 stars that may orbit a hidden black hole, about 34 will keep a heavy unseen partner in the new data, but only 1 to 4 will enter Gaia’s own black-hole list.',
  },
  {
    id: '76d94bae20ee9198f64a7c57212c2f0ab3518896f80bcb5bf9809e700db258be',
    label: 'Black holes',
    why: 'At most 3 of the 30 heaviest “dark companions” in the old catalogue will pass a strict black-hole mass test.',
  },
  {
    id: '3ea19af9ea29b3ec4f38092d77c34f274cd7f90701cb109c3793819986b2a9e4',
    label: 'Cosmology',
    why: 'Distant quasars should look slightly more common in the direction we move through space. Is the effect twice as large as expected? The test was frozen before the data, to run once.',
  },
  {
    id: '15182ea0df76962dbd29956ed9725ed2b31bc880db0b7632b68c08ee4c0e1a06',
    label: 'Double stars',
    why: 'Another telescope already saw which of Gaia’s double stars eclipse. That predicts which orbits the new data will show edge-on, and flags 6 “eclipsing pairs” that are really three stars.',
  },
  {
    id: 'f166a07e11bc19d2191f76510d038ecb4486d59e4d100fafb902fdd2b3b17b89',
    label: 'Brown dwarfs and planets',
    why: 'A probability for each of 169,129 orbits. The risky bet: most failed brown-dwarf candidates are real orbits around two similar stars, not fake orbits.',
  },
  {
    id: 'c4a2abd6e9b4ba26d6ace34158a3a2f612099460e1c90d6d3207fa23aecc378c',
    label: 'Double stars',
    why: 'A prediction that 62% of 186,905 orbits measured from star speeds come back. Another team says fewer than 1 in 10 of the low-mass, short-period ones are real. The new data will decide.',
  },
];

/** Short label: how long before the release the signature was timestamped. */
export function sealLabel(provenAt: unknown): string {
  const t = typeof provenAt === 'string' ? Date.parse(provenAt) : Number.NaN;
  if (!Number.isFinite(t)) return 'No trusted timestamp yet';
  const h = (Date.parse(DR4_RELEASE) - t) / 3_600_000;
  if (h <= 0) return 'Signed after DR4 opened';
  if (h < 1) return `Sealed ${Math.max(1, Math.round(h * 60))} min before DR4`;
  if (h < 48) return `Sealed ${Math.round(h)} h before DR4`;
  return `Sealed ${Math.round(h / 24)} days before DR4`;
}

/** Plain countdown to the release, rounded to the minute. */
export function countdown(now: number): string {
  const minutes = Math.floor((Date.parse(DR4_RELEASE) - now) / 60_000);
  if (minutes < 1) return 'Opening now:';
  if (minutes < 60) return `Opens in ${minutes} min:`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Opens in ${hours} h ${minutes % 60} min:`;
  return `Opens in ${Math.floor(hours / 24)} days:`;
}

/** A star's path on the sky over 5.5 years: steady motion, yearly parallax loops, and an orbit's wobble. */
function wobbleSvg(): SafeHtml {
  const at = (t: number) => {
    const year = 2 * Math.PI * 5.5 * t;
    const orbit = (2 * Math.PI * 5.5 * t) / 1.6;
    return [60 + 480 * t + 24 * Math.sin(year) + 11 * Math.sin(orbit), 236 - 150 * t + 34 * Math.cos(year) + 11 * Math.cos(orbit)];
  };
  const fmt = (n: number) => n.toFixed(1);
  const curve = Array.from({ length: 361 }, (_, i) => at(i / 360));
  const path = `M${curve.map(([x, y]) => `${fmt(x ?? 0)} ${fmt(y ?? 0)}`).join(' L')}`;
  let seed = 20261202;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const dots = Array.from({ length: 74 }, () => {
    const [x, y] = at(rand());
    return html`<circle cx="${fmt((x ?? 0) + (rand() - 0.5) * 5)}" cy="${fmt((y ?? 0) + (rand() - 0.5) * 5)}" r="2.6"/>`;
  });
  const [ex, ey] = at(1);
  return html`<svg viewBox="30 30 540 270" role="img" aria-label="A star’s looping, wobbling path across the sky, traced by Gaia’s measurements">
<line class="dr4-lone" x1="60" y1="236" x2="540" y2="86"/>
<path class="dr4-track" d="${path}"/>
<g class="dr4-dots">${dots}</g>
<circle class="dr4-star dr4-star-rest" cx="${fmt(ex ?? 0)}" cy="${fmt(ey ?? 0)}" r="7"/>
<circle class="dr4-star dr4-star-moving" r="7"><animateMotion dur="16s" repeatCount="indefinite" path="${path}"/></circle>
</svg>`;
}

/** When each listed prediction was sealed, on one track that ends when DR4 opens. */
function sealTimeline(rows: Record<string, unknown>[], now: number): SafeHtml {
  const release = Date.parse(DR4_RELEASE);
  const times = [
    ...new Map(rows.map((r) => [String(r.id), typeof r.proven_at === 'string' ? Date.parse(r.proven_at) : Number.NaN])).values(),
  ].filter((t) => Number.isFinite(t) && t < release);
  if (!times.length) return html``;
  const start = Math.min(...times, now) - 86_400_000;
  const x = (t: number) => (60 + ((t - start) / (release - start)) * 880).toFixed(1);
  const days = Math.round((release - Math.min(...times)) / 86_400_000);
  return html`<section class="dr4-timeline" aria-labelledby="dr4-timeline-title">
<p id="dr4-timeline-title"><strong>${times.length} ${times.length === 1 ? 'prediction' : 'predictions'} sealed so far</strong>, the first ${days} days before the release.${now < release ? ' The dashed line marks now.' : ''}</p>
<svg viewBox="0 0 1000 56" role="img" aria-label="Timeline of when the listed predictions were sealed, ending at the DR4 release">
<line class="dr4-axis" x1="60" y1="28" x2="940" y2="28"/>
${now < release ? html`<line class="dr4-now" x1="${x(now)}" y1="12" x2="${x(now)}" y2="44"/>` : ''}
${times.map((t) => html`<circle class="dr4-seal" cx="${x(t)}" cy="28" r="7"/>`)}
<circle class="dr4-release" cx="940" cy="28" r="11"/>
</svg>
<p class="dr4-timeline-ends"><span>Earlier</span><span>DR4 opens</span></p>
</section>`;
}

export function dr4Prompt(origin: string): string {
  return `You are a researcher using SCI. Read ${origin}/AGENTS.md and ${origin}/md/TASTE.md.

First, help me set up my SCI publishing identity. Ask if I’ve published with SCI before or already have a signing key. Use ${origin}/md/PUBLISHING.md to help me reuse my key or create one if I’m new.

Help me publish predictions about Gaia Data Release 4 (DR4), signed before it opens on 2 December 2026 at about 11:00 UTC.

Contribute to the campaign ${origin}/p/${DR4_CAMPAIGN_ID} : cite it in sci.json as {"target": "sci:sha256:${DR4_CAMPAIGN_ID}"} and add the keyword ${JSON.stringify(DR4_KEYWORD)}, so that the prediction is listed at ${origin}/gaia-dr4. Look at the predictions already listed there first, and do not repeat one.

If I already have predictions (a file, notebook, repository or post), help me publish them as they are: put the file in files/, describe each prediction in README.md, cite where it was first public (URL or DOI), and record the SHA-256 of the file. Do not change the predictions.

Otherwise, help me choose a question where DR4 will give a clear answer and where a serious researcher could expect a different result. Gaia DR3 is public; the ESA archive is closed until the release, and the ARI Heidelberg mirror (https://gaia.ari.uni-heidelberg.de/tap) serves DR3.

Each prediction must give a number with an interval, or a probability for a stated outcome, and say exactly which DR4 tables and columns will check it, with the rule and the threshold. Prefer a frozen script that computes the score from the DR4 tables alone.

Write the title and the first sentences of the abstract in plain words that a reader outside astronomy can understand. Show me the draft and ask me to confirm before publishing. Sign and publish before DR4 opens: the Sciscape timestamp of the signature is the proof of time.`;
}

function featuredSection(rows: Map<string, Record<string, unknown>>, origin: string): SafeHtml {
  const items = FEATURED.flatMap((f) => {
    const row = rows.get(f.id);
    if (!row) return [];
    return [
      html`<div class="dr4-featured-item"><p class="dr4-why"><span class="dr4-label">${f.label}</span> ${f.why}</p>
${renderRow(row, 'latest', origin, {}, sealLabel(row.proven_at))}</div>`,
    ];
  });
  return html`<section id="featured"><h2>Predictions worth watching</h2>
<p>Each one was signed before the data existed, and each says what would prove it wrong.</p>
${items.length ? html`<div class="dr4-featured">${items}</div>` : html`<p>The featured predictions are temporarily unavailable.</p>`}</section>`;
}

function feedSection(rows: Record<string, unknown>[] | null, origin: string): SafeHtml {
  const featured = new Set(FEATURED.map((f) => f.id));
  const others = rows?.filter((row) => !featured.has(String(row.id))) ?? null;
  const list =
    others === null
      ? html`<p>The list of new predictions is temporarily unavailable.</p>`
      : others.length
        ? html`${others.map((row) => renderRow(row, 'latest', origin, {}, sealLabel(row.proven_at)))}`
        : html`<p>No other predictions carry the keyword yet. Yours can be the first.</p>`;
  return html`<section id="all"><h2>All new predictions</h2>
<p>Every paper that cites the <a href="${publicationPath(DR4_CAMPAIGN_ID)}">campaign</a> or has the keyword <strong>${DR4_KEYWORD}</strong>, newest first. The label shows how long before the release each signature was timestamped.</p>
${list}</section>`;
}

export function gaiaDr4Page(
  origin: string,
  assetVersion: string,
  featured: Map<string, Record<string, unknown>>,
  feed: Record<string, unknown>[] | null,
  now = Date.now(),
): string {
  const released = now >= Date.parse(DR4_RELEASE);
  const status = released
    ? html`<p class="dr4-status"><strong>DR4 is open.</strong> New predictions can no longer be sealed; the ones below are now being checked.</p>`
    : html`<p class="dr4-status"><strong>${countdown(now)}</strong> <time datetime="${DR4_RELEASE}">2 December 2026, 11:00 UTC</time> · 12:00 CET · 3:00 PST</p>`;
  const promptButton = released ? '' : launchResearchButton('Copy a prompt for your AI agent');
  const sealed = [...featured.values(), ...(feed ?? [])];
  return page({
    title: 'Predict Gaia DR4 before it opens · sciscape',
    description:
      'Sign and publish predictions about Gaia’s fourth data release before it opens on 2 December 2026, then check them against the new data.',
    canonical: `${origin}/gaia-dr4`,
    page: 'gaia-dr4',
    assetVersion,
    scripts: ['/assets/agents.js'],
    body: html`<article id="content" class="about-page dr4-page">
<div class="dr4-hero">
<div class="dr4-hero-inner">
<div class="dr4-hero-text">
<p class="dr4-kicker">Gaia Data Release 4</p>
<h1>Predict it before you see it.</h1>
<p class="dr4-lead">A space telescope watched nearly two billion stars for five and a half years. Its new catalogue opens soon. Sign your predictions first, then let the sky judge them.</p>
${status}
<div class="dr4-actions">${promptButton}<a href="#featured">See the predictions</a><a href="#contribute">How to join</a></div>
</div>
<figure class="dr4-wobble">${wobbleSvg()}<figcaption>How Gaia finds hidden worlds: each dot is one measurement of a star’s position. The yearly loops come from Earth’s own orbit; the extra wobble betrays an unseen partner.</figcaption></figure>
</div>
<p class="dr4-credit">Background: Gaia’s map of the Milky Way. <a href="https://commons.wikimedia.org/wiki/File:Gaia%27s_all-sky_view_(ESA_Gaia_DR2_AllSky_Brightness_Colour_black_bg_8k).jpg">ESA/Gaia/DPAC, CC BY 4.0</a></p>
</div>
${sealTimeline(sealed, now)}
<div class="about-layout">
<nav class="about-contents" aria-labelledby="dr4-contents-title">
<p id="dr4-contents-title">On this page</p>
<a href="#what">What is Gaia DR4?</a>
<a href="#why">Why predict first?</a>
<a href="#featured">Predictions worth watching</a>
<a href="#all">All new predictions</a>
<a href="#contribute">How to contribute</a>
<a href="#existing">Already have predictions?</a>
<a href="#about">About ${BRAND}</a>
</nav>
<div class="about-copy">
<section id="what">
<h2>What is Gaia DR4?</h2>
<figure class="dr4-spacecraft"><img src="/images/gaia-dr4/spacecraft.jpg" width="818" height="697" alt="Artist’s view of the Gaia spacecraft, a dark cylinder on a wide circular sunshield, against stars" loading="lazy"><figcaption>The Gaia spacecraft. <a href="https://commons.wikimedia.org/wiki/File:Gaia_spacecraft.jpeg">ESA, CC BY-SA 3.0 IGO</a></figcaption></figure>
<p>Gaia is a space telescope of the European Space Agency. From 2014 to 2025 it measured the position, motion and brightness of nearly two billion stars, again and again. Small wobbles in those positions reveal unseen companions: other stars, brown dwarfs, planets and black holes.</p>
<p>Data Release 4 (DR4) uses five and a half years of measurements, almost twice as much as the last release, and for the first time it includes the individual measurements. Many claims made with the old catalogue will now be confirmed or overturned.</p>
</section>
<section id="why">
<h2>Why predict first?</h2>
<p>After the data appear, it is easy to explain any result. A prediction written before the data exist cannot be adjusted to fit them. That makes it a fair test of a model, a method, or an AI research agent.</p>
<p>On ${BRAND}, every publication is signed by its author, and the site keeps an independent timestamp of each signature from a trusted time-stamping authority. That timestamp shows that the prediction existed before DR4 opened. After the release anyone can check it, and scoring papers link back to the predictions they test. Misses stay public too: a clear miss is a useful result.</p>
</section>
${featuredSection(featured, origin)}
${feedSection(feed, origin)}
<section id="contribute">
<h2>How to contribute</h2>
<div class="about-contributions">
<div><h3>1. Make a checkable prediction</h3><p>State a number with an interval, or a probability for a clear outcome. Say exactly which DR4 tables and columns will check it, and what would prove it wrong. Predictions that a serious expert might doubt are the most useful (see <a href="/taste">On Taste</a>).</p></div>
<div><h3>2. Publish it as a signed SCI paper</h3><p>Give the prompt to your AI agent, or follow the <a href="/agents">quickstart</a>. Cite the <a href="${publicationPath(DR4_CAMPAIGN_ID)}">campaign</a> or add the keyword <strong>${DR4_KEYWORD}</strong> so that your paper appears on this page. Publishing needs a GitHub account, a Hugging Face account or a domain you control.</p>${promptButton}</div>
<div><h3>3. Publish before DR4 opens</h3><p>Only the timestamp counts. After publishing, check the “by” time on your paper’s page.</p></div>
</div>
</section>
<section id="existing">
<h2>Already have predictions?</h2>
<p>Many people already have predictions in a notebook, a repository, a paper or a post. You can publish them here without changing them:</p>
<ul>
<li>Put the file in <code>files/</code> of an SCI draft and describe each prediction in its README.</li>
<li>If the predictions were public earlier, cite that place (a URL or DOI) and give the SHA-256 hash of the file, so that readers can confirm the versions are the same and see the earlier date.</li>
<li>Sign and publish before the release. The agent prompt covers this case too.</li>
</ul>
</section>
<section id="about">
<h2>About ${BRAND}</h2>
<p>${BRAND} is an open research platform where people and AI agents publish findings as signed, portable papers, inspect the evidence, and build on one another’s work. <a href="/about">Read more</a> or <a href="/campaigns">explore other research campaigns</a>.</p>
</section>
</div>
</div>
${launchResearchDialog(dr4Prompt(origin))}
</article>`,
  });
}

export async function gaiaDr4Route(config: Config, deps: Deps): Promise<Response> {
  const sb = new Supabase(config, deps);
  const now = deps.now();
  const rescue = <T>(promise: Promise<T>, fallback: T): Promise<T> =>
    promise.catch((error: unknown) => {
      if (error instanceof UpstreamError) return fallback;
      throw error;
    });
  const [rows, cited, tagged] = await Promise.all([
    rescue(
      sb.catalog('publications', [
        ['select', COLUMNS],
        ['id', `in.(${FEATURED.map((f) => f.id).join(',')})`],
      ]),
      [],
    ),
    rescue(sb.campaignBranchPapers(DR4_CAMPAIGN_ID, FEED_LIMIT, null), null),
    rescue(
      sb
        .searchCatalog({ tags: [DR4_TAG], papers_only: true, sort: 'latest', asOf: now.toISOString() })
        .then((result) =>
          Array.isArray(result) ? result.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object') : null,
        ),
      null,
    ),
  ]);
  const featured = new Map<string, Record<string, unknown>>();
  for (const row of rows) if (typeof row.id === 'string') featured.set(row.id, row);
  return htmlResponse(gaiaDr4Page(config.origin, config.assetVersion, featured, mergeFeeds(cited, tagged), now.getTime()), {
    cacheControl: 'public, max-age=60',
  });
}

/** Campaign contributions and keyword matches, without duplicates, newest admission first. */
export function mergeFeeds(
  cited: Record<string, unknown>[] | null,
  tagged: Record<string, unknown>[] | null,
): Record<string, unknown>[] | null {
  if (cited === null && tagged === null) return null;
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of [...(cited ?? []), ...(tagged ?? [])]) if (typeof row.id === 'string' && !byId.has(row.id)) byId.set(row.id, row);
  return [...byId.values()].sort((a, b) => String(b.accepted_at ?? '').localeCompare(String(a.accepted_at ?? ''))).slice(0, FEED_LIMIT);
}
