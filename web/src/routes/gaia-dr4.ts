/** Gaia DR4 predictions: a plain-language landing page for predictions signed before the release. */
import type { Config, Deps } from '../env.ts';
import { launchResearchButton, launchResearchDialog, researcherPrompt } from '../html/contribution.ts';
import { BRAND, html, type SafeHtml } from '../html/html.ts';
import { page } from '../html/layout.ts';
import { renderRow } from '../html/publication-row.ts';
import { htmlResponse } from '../http.ts';
import { DR4_RELEASE } from '../shared/gaia-dr4.ts';
import { publicationPath } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';

export { DR4_RELEASE };
/** Campaign charter that predictions cite. */
export const DR4_CAMPAIGN_ID = '404569e9df5db33b9681c056a30018f329e3057fc59031338e0c651275f1444e';
/** Keyword that also lists a prediction on this page (matched after normalizeTag: trimmed, lower case). */
export const DR4_KEYWORD = 'Gaia DR4 prediction';
const CAMPAIGN_TITLE = "What will Gaia's new star catalogue show? Predictions signed before its release on 2 December 2026";
const DR4_TAG = 'gaia dr4 prediction';
const FEED_LIMIT = 100;
const COLUMNS =
  'id,public_key,title,abstract,categories,keywords,display,accepted_at,proven_at,admission_accounts,current_accounts,publisher_names,revoked,descriptors,citing_publications,upvotes,downvotes';

/** One cropped figure from a paper, shown beside a short note. Paper figures are CC BY 4.0 (SCI baseline license). */
interface Callout {
  src: string;
  width: number;
  height: number;
  alt: string;
  note: string;
  credit: string;
}

/** Hand-picked predictions in topic groups, written for a strong undergraduate outside astronomy. */
export const FEATURED_GROUPS: { title: string; intro: string; items: { id: string; why: string; figure?: Callout }[] }[] = [
  {
    title: 'Dormant black holes',
    intro:
      'A black hole that is not feeding on gas emits no light, so the only way to find one is through the star that orbits it. Gaia measures stellar positions precisely enough to fit those orbits, and an invisible companion above about 3 solar masses is a black-hole candidate. Gaia DR3 led to the discovery of Gaia BH1 and BH2, along with a longer list of weaker candidates that DR4 can now test.',
    items: [
      {
        id: 'ff74bc49dab22909b005322bc28c89d1573b23a2c60143088113fc77a3c9d30a',
        why: 'Ranks about 696,000 DR3 binary solutions for black-hole hosts using DR3 data alone; the ranking places Gaia BH2 and BH1 first and second. Of its 98 vetted candidates, it predicts that about 34 keep a heavy unseen companion in DR4, but only 1 to 4 enter Gaia’s own black-hole list.',
        figure: {
          src: '/images/gaia-dr4/fig-black-hole-ranks.png',
          width: 600,
          height: 546,
          alt: 'Line chart: the ranks of Gaia BH1 and BH2 rise from 30th and 32nd when DR3 orbits are sorted by companion mass to 2nd and 1st after the paper’s vetting.',
          note: 'Sorted by companion mass alone, the two confirmed black holes rank 30th and 32nd among DR3 orbits. The paper’s checks, which use only DR3 data, move them to 2nd and 1st.',
          credit: 'Left panel of Figure 1 of the paper, cropped. CC BY 4.0.',
        },
      },
      {
        id: '76d94bae20ee9198f64a7c57212c2f0ab3518896f80bcb5bf9809e700db258be',
        why: 'Of the 30 DR3 orbits that imply the heaviest dark companions, at most 3 will pass a strict DR4 test: a well-measured orbit whose companion is, with 84% probability, at least 3 solar masses and heavier than the visible star. Its vetted top 100 should yield 5 to 14.',
      },
    ],
  },
  {
    title: 'Planets and brown dwarfs',
    intro:
      'Brown dwarfs, at roughly 13 to 80 Jupiter masses, are too massive to be planets and too light to fuse hydrogen. Gaia DR3 listed about 1,600 orbits whose companion could be a brown dwarf or a giant planet. Radial-velocity follow-up of a subset has already shown that many are binaries of two stars instead.',
    items: [
      {
        id: 'f166a07e11bc19d2191f76510d038ecb4486d59e4d100fafb902fdd2b3b17b89',
        why: 'Gives each of the 169,129 DR3 astrometric orbits a probability that DR4 recovers the same period, and each of the 1,610 substellar candidates a probability that its companion stays below 80 Jupiter masses. The averages are 85% and 43%. The gap is the bet: most failed candidates have real orbits, but the companion is a second star whose light blends with the first, which made DR3 underestimate its mass.',
        figure: {
          src: '/images/gaia-dr4/fig-orbit-recovery.png',
          width: 718,
          height: 520,
          alt: 'Line chart of the predicted chance that DR4 recovers each DR3 orbit against orbital period, for four solution types, with dips near 365 days and a decline beyond about 1,000 days.',
          note: 'The dip at one year and the fall beyond about 1,000 days are the model’s main warnings. A one-year “orbit” can be the parallax motion fitted by mistake, and DR3’s 34 months of data could not cover longer orbits.',
          credit: 'Left panel of the paper’s period figure, cropped. CC BY 4.0.',
        },
      },
      {
        id: 'd685d25cb233aed6fb7b6da78d5d84fca41e481e439e978e169386114df52877',
        why: 'Nine predictions, each held at 40% to 70% confidence, with a frozen test for each. The boldest disagrees with the paper above: two equal stars blend into a centre of light that barely moves, so DR4 will again give brown-dwarf masses to most known twin-star impostors. Of the 216 DR3 candidates below 40 Jupiter masses, it expects at least 100 to stay substellar in DR4; the paper above expects 58.',
      },
      {
        id: '9621cf0e6e745afcaeda967e31408dfd9fb324463a9ebf343c558ae39067778a',
        why: 'Gaia also records brightness, so it can catch a planet dimming its star. But it visits each star only every few weeks, so it often sees just one or two dips, and a wrong period fits them as well as the right one. In DR3 only 7.5% of known planets in its transit table had the correct period. Using Gaia’s fixed scanning pattern, the paper counts how many dips Gaia saw for each of 4,830 known planets. It predicts DR4’s table will list 250 to 550 of them, with 12% to 60% of periods right, mostly for planets caught in eight or more dips.',
      },
    ],
  },
  {
    title: 'Binary stars',
    intro:
      'Most stars have a companion. Gaia detects binaries in two ways: astrometrically, from the star’s wobble on the sky, and spectroscopically, from the Doppler shift of its spectrum as it moves toward and away from us. DR4 refits both kinds with twice the observing time, which tests the DR3 orbits directly.',
    items: [
      {
        id: '15182ea0df76962dbd29956ed9725ed2b31bc880db0b7632b68c08ee4c0e1a06',
        why: 'NASA’s TESS satellite recorded eclipses in some Gaia binaries with periods under 200 days. Eclipses require a nearly edge-on orbit, so this predicts the inclinations DR4 will measure for 779 systems, and identifies 6 of 72 apparently eclipsing binaries as compact triples.',
      },
      {
        id: 'c4a2abd6e9b4ba26d6ace34158a3a2f612099460e1c90d6d3207fa23aecc378c',
        why: 'Predicts that DR4 recovers the same period for 62% of DR3’s 186,905 spectroscopic orbits, and for 32% of the 12,454 with low-mass companions and periods under 20 days. Another group, using TESS light curves, argues that fewer than 10% of comparable orbits are real. DR4 will separate the two forecasts.',
      },
      {
        id: '9b02e3f27465590536d07598df42645dacd36b604e33b537fdf179cbf626ea8d',
        why: 'In DR3, 338,215 stars drifted across the sky along a curve, a sign of an unseen companion, but 34 months of data were too short to fit an orbit. With 66 months, DR4 can fit orbits up to about 5 years. The paper gives each star a probability of getting an orbit and a range for its period. Its main bet: 30% to 63% of them get one (about 158,600 at the central 47%), with a median period of 1,280 to 2,000 days. The authors flag their model as uncalibrated, since no earlier release lets them check it.',
      },
    ],
  },
  {
    title: 'Stars passing the Sun',
    intro:
      'Over millions of years, other stars pass close to the Sun. A pass within about 1 parsec (3.3 light-years) can disturb the Oort cloud of comets at the edge of the Solar System. Predicting these flybys needs each star’s position, its motion across the sky, its speed toward or away from us, and a model of the Milky Way’s gravity. DR4 improves the first three and adds speeds for stars that had none.',
    items: [
      {
        id: 'e8769c54d62b4da515c75e8f9b68e4be9094f3692066059db9b3e0eb5716bfd4',
        why: 'Gliese 710 is the closest known future flyby, in about 1.3 million years. The paper finds a small coordinate error in earlier flyby lists; fixing it puts the closest approach at 0.052 pc (about 10,700 AU, inside the Oort cloud). It gives a 1.5% chance that DR4 reveals any star passing closer. It also predicts that DR4, combined with a modern model of the Milky Way’s gravity, leaves only about 13 of the 29 DR3 candidates passing within 1 pc.',
      },
    ],
  },
  {
    title: 'Testing gravity',
    intro:
      'Stars at the edges of galaxies orbit faster than their visible mass allows. Most astronomers attribute this to dark matter. MOND, the main alternative, changes gravity itself below an acceleration of about 1e-10 m/s². Pairs of stars thousands of AU apart feel accelerations that small, so their orbital speeds are a direct test without dark matter. Analyses of DR3 reached opposite conclusions, mostly because of choices made after seeing the data.',
    items: [
      {
        id: '8e41e41a1eed6d775fa453366e8f87d9e2a74ff513df74178e9d4b74c447c9fa',
        why: 'Freezes one complete analysis before DR4, so it can be rerun unchanged. On DR3 it finds that the widest pairs move about 7% faster than Newtonian gravity predicts, with an uncertainty that does not exclude Newton. MOND would predict 12% to 16% faster on this measure. The bet is that the excess shrinks in DR4, because DR4 will expose more hidden third stars that sped up some pairs.',
      },
    ],
  },
  {
    title: 'Cosmology',
    intro:
      'The Solar System moves at about 370 km/s relative to the cosmic microwave background, so distant sources should appear slightly more numerous in the direction of motion. Several quasar surveys find this dipole about twice the expected size. If that holds, it conflicts with the standard assumption that the universe is statistically the same in every direction.',
    items: [
      {
        id: '3ea19af9ea29b3ec4f38092d77c34f274cd7f90701cb109c3793819986b2a9e4',
        why: 'A test frozen before the release asks whether the quasar dipole in DR4 matches the expected amplitude or is twice as large. On DR3 the same pipeline gives 3.9 ± 1.5 times the expected amplitude, too uncertain to choose between the two, so the DR4 quasar sample decides.',
      },
    ],
  },
];

/** Every featured prediction, in display order. */
export const FEATURED = FEATURED_GROUPS.flatMap((group) => group.items);

/** Other papers that freeze a test or forecast for DR4 but neither cite the campaign nor carry the keyword. */
export const ALSO_LISTED = [
  '1453e880c7b59da3fa3be3a62cbfb350199570f220c03d3457afeb7d2d588596',
  'bf1b5671599ef2ced061b3e47dd11b4902633ce08e2c7c9dbdbb3cb8c09464e3',
  '08d4437dc77f302cba2d94c7bafe1200e7d366d668407d76fc47a91413c8e3da',
  'eee3c7c911ea8a7ae5581644bc9fdcb9fccec1bea128e097bd68c558405bb7a7',
  '3b195dc870321e9418e85d1267aac16492e36eb3575cef47f9f3f246cdad2eb5',
  'f45c21107da0b643394863157a01c1bafe7e9548778b959b8ff2c89fd0f6f59d',
  'd623adb3878386959748b1f8860c5122dc2be57175d313872670e612f951bd21',
  '90dd25718d986ce27cdaf6d715839f764ac510cbbb5cc04c312fc8cbb79913f5',
  '9ff3ac5c4848363c0bfcd2a7aac1fa6b5f01f8d186eaccc9f3d561c1abdccee8',
  'd68a069ac0a89b62299812bbc55092bca82478d2996b5540c16258ffea3901e2',
  'a1155e992efe4f73d50f261bba67ad8d70742d49efec325bf5f8e339bacb8049',
  'fb148e6a09fb24bad711ffe709e75ccb4a1902e01d75ea965679f24125fafc74',
  '7f59fa76adb4d6502e6684d469d7ab3ebe0501b0aa0b6e9be244186d43d3782c',
  '281f9f0494f33fe0b405bc437f14ec1ff08d39b7340aadd6a82478c73623458d',
  'a07e76eb8aafd1044f6689b21e175338f71a0273e4ec67e9580c75f057f2e3cf',
  '0dd07e2edabce3b7ff1ed01ef4ed2ead918dc180505ec6f9630ae711aa6f43f1',
  'fbb90dd814b53bdb232226f88a51da1c40cfe57759ab0f0ab5c9eec32ff468cf',
  'c8b8e8a4464ff598a1c03b23b6726bb7787dbe36151cd5f5ac5db2124a6b1312',
  '2c6ff02ccbe01b1161d70b4e4d263c0022a296af52a1b1d49713b6564a638afc',
  '5c9c802657275a92b8b8a994a6ba80bbf0070433b14f050255acacfedd35d0f1',
  '063d84fb359958dbe992ea897c32c9eceb59692ff172586813bb6a073dbd57ce',
  '4069ba26649fc00a4ce2896e0222171296ec7c50f958cd5e126ca48b7bbc8656',
  '23c212c1a5edb0801dd9382e01f250a8e0ae7aee91b7f69978f6448f67026eea',
  'b2fe35ed6db55bc7e105a2e265a1ac8424ba1323789250d082c7258a88e7e5b7',
  '2dbd21f718e46a3c7c56612cd45ba56d9bd29f6aa4bc33ce6851dcf0a2ab3161',
  'db9283785e58f446d51fb0d3d0021f9628f964091e40055e7548c1aa3f7b52c7',
  '15bd7dbd44cbadf433772365cc09cab6a863303f7eb639d7e1d1468b3a3d6358',
  'de487d9ae7d6256d8b88e23fe5eed1ad80eeca897f10613bcfb220514d9823a5',
];

/** Totals from the first checks against DR4 (2-3 December 2026), counted per sealed claim. */
export const RESULTS_SUMMARY = { papers: 36, held: 129, missed: 75, untested: 73 };

/** Notable first results, each linking to the prediction it tests (and to its scorecard, if one is published). */
export const RESULTS: { verdict: 'Held' | 'Missed' | 'Mixed'; text: string; id: string; scorecard?: string }[] = [
  {
    verdict: 'Held',
    text: 'Gaia’s onboard log recorded the fading afterglow of the gamma-ray burst GRB 141221A in December 2014. The row is 8 milliseconds from the predicted time and 0.35 arcseconds from the burst position.',
    id: 'db9283785e58f446d51fb0d3d0021f9628f964091e40055e7548c1aa3f7b52c7',
  },
  {
    verdict: 'Held',
    text: 'Gaia measured four nova stars in the Magellanic Clouds 1.5 to 14 days before they erupted, as forecast with probabilities of 0.69 to 0.91. The two stars given about 0.3 had no such measurement.',
    id: '15bd7dbd44cbadf433772365cc09cab6a863303f7eb639d7e1d1468b3a3d6358',
  },
  {
    verdict: 'Held',
    text: 'Of 98 vetted black-hole candidates from DR3, 36 keep a heavy unseen companion in DR4, inside the predicted 28 to 40. None of them is among the 26 black holes that DR4 names.',
    id: 'ff74bc49dab22909b005322bc28c89d1573b23a2c60143088113fc77a3c9d30a',
  },
  {
    verdict: 'Missed',
    text: 'DR4 has 553 stars with a dark companion heavy enough to pass a strict black-hole mass test. The forecast was 30 to 200.',
    id: '76d94bae20ee9198f64a7c57212c2f0ab3518896f80bcb5bf9809e700db258be',
  },
  {
    verdict: 'Held',
    text: 'Pairs of stars far apart that move fast relative to each other received Gaia’s binary flag 4.5 times as often as slow pairs. The forecast was at least 4 times.',
    id: '7f59fa76adb4d6502e6684d469d7ab3ebe0501b0aa0b6e9be244186d43d3782c',
    scorecard: '311e621c149f734f13813ef16527b7b3cb31bf6da5962db161910435689e905d',
  },
  {
    verdict: 'Mixed',
    text: 'DR4 recovered 92% of the DR3 orbits found from a star’s wobble, more than the forecast 86%. It still gives brown-dwarf masses to 58 of 69 pairs of ordinary stars that spectra had already identified.',
    id: 'f166a07e11bc19d2191f76510d038ecb4486d59e4d100fafb902fdd2b3b17b89',
    scorecard: '2ef685907e3ecb3e5fd9330e5c9edc0934d6b0fa841c0357574763ebe16eca96',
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

/** Days, hours, minutes and seconds to the release; /assets/gaia-dr4.js keeps it ticking. */
function countdownTimer(now: number): SafeHtml {
  const left = Math.max(0, Math.floor((Date.parse(DR4_RELEASE) - now) / 1000));
  const values = [Math.floor(left / 86_400), Math.floor(left / 3600) % 24, Math.floor(left / 60) % 60, left % 60];
  const units: [string, string][] = [
    ['days', 'days'],
    ['hours', 'hours'],
    ['minutes', 'min'],
    ['seconds', 'sec'],
  ];
  return html`<div class="dr4-countdown" data-dr4-countdown="${DR4_RELEASE}" role="timer" aria-label="${countdown(now).replace(/:$/, '')}">${units.map(
    ([unit, label], i) => html`<div><span data-unit="${unit}">${String(values[i]).padStart(2, '0')}</span><small>${label}</small></div>`,
  )}</div>
<p class="dr4-when">Opens <time datetime="${DR4_RELEASE}">2 December 2026 at 11:00 UTC</time> · 12:00 CET · 3:00 PST</p>`;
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

/** The site's standard researcher prompt (as in AGENTS.md) for the Gaia DR4 campaign, plus the Gaia specifics. */
export function dr4Prompt(origin: string): string {
  const base = researcherPrompt(origin, {
    title: CAMPAIGN_TITLE,
    url: `${origin}${publicationPath(DR4_CAMPAIGN_ID)}`,
    id: DR4_CAMPAIGN_ID,
    hasWorkflows: false,
  });
  return `${base}

About this campaign: Gaia Data Release 4 (DR4) opens on 2 December 2026 at about 11:00 UTC (${'https://www.cosmos.esa.int/web/gaia/data-release-4'}). Make predictions about what DR4 will show, and sign and publish them before it opens: the Sciscape timestamp of the signature proves the prediction came before the data. Use everything public from before the release: all earlier Gaia data (DR1, DR2, DR3 and the Focused Product Release; the ESA archive is closed until DR4, and the ARI Heidelberg mirror https://gaia.ari.uni-heidelberg.de/tap serves DR3), other surveys and catalogues, and published research and papers, including the predictions already listed at ${origin}/gaia-dr4 (do not repeat one). Each prediction must give a number with an interval, or a probability for a stated outcome, and say exactly which DR4 tables and columns will check it, with the rule and the threshold. Add the keyword ${JSON.stringify(DR4_KEYWORD)} to sci.json.

Start the abstract and the README with two or three sentences written for a strong undergraduate outside astronomy: what you predict, with its numbers, why it matters, and what result would prove it wrong. Define each technical term briefly the first time you use it. Keep one idea per sentence, use no promotional words, and make no claim stronger than the evidence. These sentences are shown on ${origin}/gaia-dr4.

If I already have predictions or results (a file, notebook, repository, paper or post), help me publish them as they are instead: put the files in files/, describe each prediction or result in README.md, cite where it was first public (URL or DOI), and record the SHA-256 of each file so that readers can confirm the earlier version. Do not change them.`;
}

/** In-page anchor for a featured group, e.g. "Dormant black holes" -> "dormant-black-holes". */
export function groupAnchor(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Short names for the featured groups in the phone contents bar. */
const SHORT_GROUP_NAMES: Record<string, string> = {
  'Dormant black holes': 'Black holes',
  'Planets and brown dwarfs': 'Planets',
  'Binary stars': 'Binary stars',
  'Stars passing the Sun': 'Flybys',
  'Testing gravity': 'Gravity',
  Cosmology: 'Cosmology',
};

/** One scrollable row of section links, sticky at the top on phones (the sidebar is hidden there). */
function phoneContents(released: boolean): SafeHtml {
  const links: [string, string][] = [
    ['#what', 'What is Gaia'],
    ...(released ? [['#results', 'First results'] as [string, string]] : []),
    ...FEATURED_GROUPS.map((g): [string, string] => [`#${groupAnchor(g.title)}`, SHORT_GROUP_NAMES[g.title] ?? g.title]),
    ['#all', 'All papers'],
    ['#contribute', 'How to join'],
    ['#existing', 'Existing predictions'],
  ];
  return html`<nav class="dr4-phone-nav" aria-label="On this page">${links.map(([href, label]) => html`<a href="${href}">${label}</a>`)}</nav>`;
}

/** A small figure with an arrow and a short note beside it (below it on narrow screens). */
function callout(figure: Callout, id: string): SafeHtml {
  return html`<figure class="dr4-callout">
<a href="${publicationPath(id)}"><img src="${figure.src}" width="${figure.width}" height="${figure.height}" alt="${figure.alt}" loading="lazy"></a>
<figcaption><svg class="dr4-arrow" viewBox="0 0 40 16" aria-hidden="true"><path d="M39 8H3m7-6-7 6 7 6"/></svg><span>${figure.note}</span><small>${figure.credit}</small></figcaption>
</figure>`;
}

function resultsSection(): SafeHtml {
  const { papers, held, missed, untested } = RESULTS_SUMMARY;
  const items = RESULTS.map(
    (r) =>
      html`<li><span class="dr4-verdict dr4-verdict-${r.verdict.toLowerCase()}">${r.verdict}</span> ${r.text} <a href="${publicationPath(r.id)}">Prediction</a>${r.scorecard ? html` · <a href="${publicationPath(r.scorecard)}">Scorecard</a>` : ''}</li>`,
  );
  return html`<section id="results">
<h2>First results</h2>
<p>We checked ${papers} papers from this page against DR4, using each paper’s own sealed rule and threshold. Of the ${held + missed} claims that DR4 can already test, ${held} held and ${missed} missed. Another ${untested} cannot be scored. Some need code that the authors have not released yet. In others, the paper’s own rule declares the test void because DR4 has too little data, or the claim is a simulation or design choice that no observation can test.</p>
<ul class="dr4-results">${items}</ul>
<p class="dr4-results-note">Checks run by AI agents from 2 to 6 December 2026. The authors have not reviewed them yet. A paper’s claims vary in number and difficulty, so the totals do not rank papers.</p>
</section>`;
}

function featuredSection(rows: Map<string, Record<string, unknown>>, origin: string): SafeHtml {
  const groups = FEATURED_GROUPS.flatMap((group) => {
    const items = group.items.flatMap((f) => {
      const row = rows.get(f.id);
      if (!row) return [];
      return [
        html`<div class="dr4-featured-item"><p class="dr4-why">${f.why}</p>
${renderRow(row, 'latest', origin, {}, sealLabel(row.proven_at))}${f.figure ? callout(f.figure, f.id) : ''}</div>`,
      ];
    });
    if (!items.length) return [];
    return [
      html`<div class="dr4-group" id="${groupAnchor(group.title)}"><h3>${group.title}</h3><p class="dr4-group-intro">${group.intro}</p>${items}</div>`,
    ];
  });
  return html`<section id="featured"><h2>Predictions worth watching</h2>
<p>Each one was signed before the data existed, and each says what result would prove it wrong.</p>
${groups.length ? html`<div class="dr4-featured">${groups}</div>` : html`<p>The featured predictions are temporarily unavailable.</p>`}</section>`;
}

function feedSection(rows: Record<string, unknown>[] | null, origin: string): SafeHtml {
  const list =
    rows === null
      ? html`<p>The list of papers is temporarily unavailable.</p>`
      : rows.length
        ? html`${rows.map((row) => renderRow(row, 'latest', origin, {}, sealLabel(row.proven_at)))}`
        : html`<p>No papers yet. Yours can be the first.</p>`;
  return html`<section id="all"><h2>All Gaia DR4 papers</h2>
<p>Every paper on ${BRAND} that makes a prediction or freezes a test for DR4: the featured ones above, every paper that cites the <a href="${publicationPath(DR4_CAMPAIGN_ID)}">campaign</a> or has the keyword <strong>${DR4_KEYWORD}</strong>, and others we have found. Newest first; the label shows how long before the release each signature was timestamped.</p>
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
    : countdownTimer(now);
  const promptButton = released ? '' : launchResearchButton('Copy a prompt for your AI agent');
  const sealed = [...featured.values(), ...(feed ?? [])];
  const heading = released
    ? 'Gaia DR4 is out. Here are the predictions made before it.'
    : 'Gaia DR4 is releasing tonight, share your predictions here!';
  const lead = released
    ? html`These predictions were signed before the data existed. Now anyone can check them against the new catalogue.`
    : html`In preparation for this super exciting release, dispatch some agents to look through the data and make interesting, novel predictions about the stars. If you already have predictions OR if you want to make new ones, you can link them here by pointing your agents at our <a href="/AGENTS.md">AGENTS.md</a> file &amp; mention you’re hoping to contribute to the <a href="${publicationPath(DR4_CAMPAIGN_ID)}">Gaia campaign</a>. All results will be signed to your name and account.`;
  return page({
    title: 'Predict Gaia DR4 before it opens · sciscape',
    description:
      'Sign and publish predictions about Gaia’s fourth data release before it opens on 2 December 2026, then check them against the new data.',
    canonical: `${origin}/gaia-dr4`,
    page: 'gaia-dr4',
    assetVersion,
    scripts: ['/assets/agents.js', '/assets/gaia-dr4.js'],
    body: html`<article id="content" class="about-page dr4-page">
<div class="dr4-hero">
<div class="dr4-hero-inner">
<div class="dr4-hero-text">
<h1>${heading}</h1>
<p class="dr4-lead">${lead}</p>
${status}
<div class="dr4-actions">${promptButton}<a href="#predictions">See the predictions</a><a href="#contribute">How to join</a></div>
</div>
<figure class="dr4-wobble">${wobbleSvg()}<figcaption>Each dot is one Gaia measurement of a star’s position. The star drifts across the sky along the dashed line. Earth’s yearly trip around the Sun adds one loop a year (parallax). If the star has a companion, the two circle their shared centre of mass, so the star also traces a small orbit of its own. Measuring that motion, called <a href="https://en.wikipedia.org/wiki/Methods_of_detecting_exoplanets#Astrometry">astrometry</a>, reveals companions too faint to see: other stars, brown dwarfs, planets and black holes.</figcaption></figure>
</div>
<p class="dr4-credit">Background: Gaia’s map of the Milky Way. <a href="https://commons.wikimedia.org/wiki/File:Gaia%27s_all-sky_view_(ESA_Gaia_DR2_AllSky_Brightness_Colour_black_bg_8k).jpg">ESA/Gaia/DPAC, CC BY 4.0</a></p>
</div>
${phoneContents(released)}
<div class="about-layout">
<nav class="about-contents" aria-labelledby="dr4-contents-title">
<p id="dr4-contents-title">On this page</p>
<a href="#what">What is Gaia DR4?</a>
${released ? html`<a href="#results">First results</a>` : ''}
<a href="#predictions">Predictions</a>
${FEATURED_GROUPS.map((g) => html`<a class="dr4-sub" href="#${groupAnchor(g.title)}">${g.title}</a>`)}
<a class="dr4-sub" href="#all">All Gaia DR4 papers</a>
<a href="#contribute">How to contribute</a>
<a href="#existing">Already have predictions?</a>
<a href="#why">Why predict first?</a>
<a href="#about">About ${BRAND}</a>
</nav>
<div class="about-copy">
<section id="what">
<h2>What is Gaia DR4?</h2>
<figure class="dr4-spacecraft"><img src="/images/gaia-dr4/spacecraft.jpg" width="818" height="697" alt="Artist’s view of the Gaia spacecraft, a dark cylinder on a wide circular sunshield, against stars" loading="lazy"><figcaption>The Gaia spacecraft. <a href="https://commons.wikimedia.org/wiki/File:Gaia_spacecraft.jpeg">ESA, CC BY-SA 3.0 IGO</a></figcaption></figure>
<p>Gaia is a space telescope of the European Space Agency. From 2014 to 2025 it measured the position, motion and brightness of nearly two billion stars, again and again. Small wobbles in those positions reveal unseen companions: other stars, brown dwarfs, planets and black holes.</p>
<p>Data Release 4 (DR4) uses five and a half years of measurements, almost twice as much as the last release, and for the first time it includes the individual measurements. Many claims made with the old catalogue will now be confirmed or overturned. Read ESA’s <a href="https://www.cosmos.esa.int/web/gaia/data-release-4">Gaia Data Release 4 page</a> for what the release contains and how to access it.</p>
<p class="dr4-thanks">Thank you to the Gaia team: the scientists and engineers of ESA and of the Gaia Data Processing and Analysis Consortium (DPAC), who built and flew the spacecraft and spent years turning its measurements into a catalogue that everyone can use for free. Every prediction on this page rests on their work.</p>
</section>
${released ? resultsSection() : ''}
<div id="predictions">
${sealTimeline(sealed, now)}
${featuredSection(featured, origin)}
${feedSection(feed, origin)}
</div>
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
<section id="why">
<h2>Why predict first?</h2>
<p>After the data appear, it is easy to explain any result. A prediction written before the data exist cannot be adjusted to fit them. That makes it a fair test of a model, a method, or an AI research agent.</p>
<p>On ${BRAND}, every publication is signed by its author, and the site keeps an independent timestamp of each signature from a trusted time-stamping authority. That timestamp shows that the prediction existed before DR4 opened. After the release anyone can check it, and scoring papers link back to the predictions they test. Misses stay public too: a clear miss is a useful result.</p>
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
        ['id', `in.(${[...FEATURED.map((f) => f.id), ...ALSO_LISTED].join(',')})`],
      ]),
      null,
    ),
    rescue(sb.campaignBranchPapers(DR4_CAMPAIGN_ID, 50, null), null),
    rescue(
      sb
        .searchCatalog({ tags: [DR4_TAG], papers_only: true, sort: 'latest', asOf: now.toISOString() })
        .then((result) =>
          Array.isArray(result) ? result.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object') : null,
        ),
      null,
    ),
  ]);
  const featuredIds = new Set(FEATURED.map((f) => f.id));
  const featured = new Map<string, Record<string, unknown>>();
  for (const row of rows ?? []) if (typeof row.id === 'string' && featuredIds.has(row.id)) featured.set(row.id, row);
  return htmlResponse(gaiaDr4Page(config.origin, config.assetVersion, featured, mergeFeeds(rows, cited, tagged), now.getTime()), {
    cacheControl: 'public, max-age=60',
  });
}

/** Listed, campaign and keyword papers, without duplicates, newest admission first; null only if every source failed. */
export function mergeFeeds(...sources: (Record<string, unknown>[] | null)[]): Record<string, unknown>[] | null {
  if (sources.every((source) => source === null)) return null;
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of sources.flatMap((source) => source ?? [])) if (typeof row.id === 'string' && !byId.has(row.id)) byId.set(row.id, row);
  return [...byId.values()].sort((a, b) => String(b.accepted_at ?? '').localeCompare(String(a.accepted_at ?? ''))).slice(0, FEED_LIMIT);
}
