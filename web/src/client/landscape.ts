/**
 * Landscape issue enhancements. Issue modules render plain HTML: editor's notes as `title` attributes (or SVG
 * `<title>` children) and campaign maps as ordinary sections linked from cards. This script turns notes into
 * one shared tooltip (hover, focus or tap) and opens a linked map in a dialog. Without it, everything still reads.
 */

const NOTE = 'mark.landscape-note[title], .landscape-tree .lt-node';

/** Moves native titles into data-note so the browser's own tooltip does not double up with ours. */
function collectNotes(root: ParentNode): void {
  for (const element of root.querySelectorAll<Element>(NOTE)) {
    const svgTitle = element.querySelector(':scope > title');
    const note = element.getAttribute('title') ?? svgTitle?.textContent ?? '';
    if (!note) continue;
    element.setAttribute('data-note', note);
    element.removeAttribute('title');
    svgTitle?.remove();
    if (!element.hasAttribute('aria-label') && element instanceof SVGElement) element.setAttribute('aria-label', note);
    if (element instanceof HTMLElement) element.setAttribute('aria-description', note);
  }
}

function wireTooltip(): HTMLElement {
  const tip = document.createElement('div');
  tip.className = 'landscape-tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  let current: Element | null = null;
  let shownAt = 0;

  const show = (element: Element): void => {
    const note = element.getAttribute('data-note');
    if (!note) return;
    current = element;
    shownAt = Date.now();
    tip.textContent = note;
    tip.hidden = false;
    const rect = element.getBoundingClientRect();
    tip.style.maxWidth = `${Math.min(320, innerWidth - 16)}px`;
    const x = Math.min(Math.max(8, rect.left + rect.width / 2 - tip.offsetWidth / 2), innerWidth - tip.offsetWidth - 8);
    let y = rect.top - tip.offsetHeight - 8;
    if (y < 8) y = rect.bottom + 8;
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  };
  const hide = (): void => {
    current = null;
    tip.hidden = true;
  };
  const find = (target: EventTarget | null): Element | null => (target instanceof Element ? target.closest('[data-note]') : null);

  document.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch') return;
    const element = find(event.target);
    if (element) show(element);
  });
  document.addEventListener('pointerout', (event) => {
    if (event.pointerType === 'touch') return;
    const element = find(event.target);
    if (element && !(event.relatedTarget instanceof Node && element.contains(event.relatedTarget))) hide();
  });
  document.addEventListener('focusin', (event) => {
    const element = find(event.target);
    if (element) show(element);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('click', (event) => {
    const element = find(event.target);
    if (element && !(event.target instanceof Element && event.target.closest('a'))) {
      if (element !== current) show(element);
      else if (Date.now() - shownAt > 400) hide();
    } else if (!element) hide();
  });
  addEventListener('scroll', () => current && hide(), { passive: true, capture: true });
  document.addEventListener('keydown', (event) => event.key === 'Escape' && hide());
  return tip;
}

function wireMaps(root: HTMLElement, tip: HTMLElement): void {
  const maps = root.querySelector<HTMLElement>('.landscape-maps');
  if (!maps || typeof HTMLDialogElement !== 'function') return;
  root.classList.add('landscape-maps-dialog');
  const dialog = document.createElement('dialog');
  dialog.className = 'landscape-map-dialog';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'landscape-map-close';
  close.textContent = 'Close';
  const body = document.createElement('div');
  body.className = 'landscape-map-dialog-body';
  body.append(close);
  dialog.append(body);
  document.body.append(dialog);
  let open: { map: HTMLElement; marker: Comment } | null = null;

  const openMap = (id: string): boolean => {
    const map = document.getElementById(id);
    if (!map?.classList.contains('landscape-map')) return false;
    if (open) dialog.close();
    const marker = document.createComment('map');
    map.before(marker);
    body.append(map, tip);
    open = { map, marker };
    dialog.setAttribute('aria-labelledby', `${id}-title`);
    dialog.showModal();
    close.focus();
    history.replaceState(null, '', `#${id}`);
    return true;
  };
  dialog.addEventListener('close', () => {
    tip.hidden = true;
    document.body.append(tip);
    if (open) open.marker.replaceWith(open.map);
    open = null;
    history.replaceState(null, '', location.pathname + location.search);
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => event.target === dialog && dialog.close());
  root.addEventListener('click', (event) => {
    const card = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[data-map]') : null;
    if (card?.dataset.map && openMap(card.dataset.map)) event.preventDefault();
  });
  if (location.hash.startsWith('#map-')) openMap(location.hash.slice(1));
}

const root = document.querySelector<HTMLElement>('.landscape');
if (root) {
  collectNotes(root);
  const tip = wireTooltip();
  wireMaps(root, tip);
}

export {};
