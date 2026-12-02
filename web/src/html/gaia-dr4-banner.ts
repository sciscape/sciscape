/** Small sidebar banner pointing to the Gaia DR4 predictions page, over Gaia's Milky Way map. */
import { DR4_RELEASE } from '../shared/gaia-dr4.ts';
import { html, type SafeHtml } from './html.ts';

export function gaiaDr4Banner(now = Date.now()): SafeHtml {
  const released = now >= Date.parse(DR4_RELEASE);
  return html`<a class="dr4-banner" href="/gaia-dr4">
<span class="dr4-banner-kicker">${released ? 'Gaia DR4 is out · predictions being checked' : 'Gaia DR4 opens 2 Dec · 11:00 UTC'}</span>
<span class="dr4-banner-title">Gaia DR4 predictions!</span>
<span class="dr4-banner-cta">${released ? 'See how they did' : 'Share yours'} <span aria-hidden="true">→</span></span>
</a>`;
}
