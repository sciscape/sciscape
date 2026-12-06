// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';

const MARKUP = `<article class="landscape">
<p>A <mark class="landscape-note" tabindex="0" title="Why it matters">notable phrase</mark>.</p>
<a class="landscape-ccard" href="#map-abc" data-map="map-abc">Open the map</a>
<section class="landscape-maps"><article class="landscape-map" id="map-abc"><h3 id="map-abc-title">Map</h3>
<svg class="landscape-tree"><g class="lt-node lt-open" tabindex="0"><title>Open. Not tested yet.</title><rect></rect></g></svg></article></section>
</article>`;

beforeAll(async () => {
  document.body.innerHTML = MARKUP;
  // jsdom does not implement modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
  await import('../../src/client/landscape.ts');
});

describe('Landscape enhancements', () => {
  it('moves editor notes out of native titles and shows them on focus', () => {
    const mark = document.querySelector('mark.landscape-note');
    expect(mark?.getAttribute('title')).toBeNull();
    expect(mark?.getAttribute('data-note')).toBe('Why it matters');
    const node = document.querySelector('.lt-node');
    expect(node?.querySelector('title')).toBeNull();
    expect(node?.getAttribute('data-note')).toBe('Open. Not tested yet.');
    (mark as HTMLElement).focus();
    const tip = document.querySelector<HTMLElement>('.landscape-tip');
    expect(tip?.hidden).toBe(false);
    expect(tip?.textContent).toBe('Why it matters');
  });

  it('opens a campaign map in a dialog and puts it back on close', () => {
    expect(document.querySelector('.landscape')?.classList.contains('landscape-maps-dialog')).toBe(true);
    document.querySelector<HTMLAnchorElement>('a[data-map]')?.click();
    const dialog = document.querySelector('dialog.landscape-map-dialog');
    expect(dialog?.hasAttribute('open')).toBe(true);
    expect(dialog?.querySelector('#map-abc')).not.toBeNull();
    expect(dialog?.getAttribute('aria-labelledby')).toBe('map-abc-title');
    document.querySelector<HTMLButtonElement>('.landscape-map-close')?.click();
    expect(dialog?.hasAttribute('open')).toBe(false);
    expect(document.querySelector('.landscape-maps #map-abc')).not.toBeNull();
  });
});
