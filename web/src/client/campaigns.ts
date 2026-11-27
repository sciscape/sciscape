import { wirePromptPacks } from './prompt-packs.ts';
/** Load only when a reader opens a preview; use text nodes for catalog content. */
export async function loadCampaignPapers(evidence: HTMLDetailsElement, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<void> {
  const id = evidence.dataset.campaignId;
  const list = evidence.querySelector<HTMLElement>('.tree-paper-list');
  if (!id || !/^[0-9a-f]{64}$/.test(id) || !list) return;
  list.textContent = 'Loading citing papers…';
  try {
    const response = await fetcher(`/api/campaigns/${id}/preview`, { signal, credentials: 'omit' });
    if (!response.ok) throw new Error('Preview unavailable');
    const data = (await response.json()) as { papers?: unknown; has_more?: unknown };
    if (!Array.isArray(data.papers) || data.papers.length > 5 || typeof data.has_more !== 'boolean') throw new Error('Invalid preview');
    const items = document.createElement('ul');
    for (const paper of data.papers) {
      if (
        !paper ||
        typeof paper.id !== 'string' ||
        !/^[0-9a-f]{64}$/.test(paper.id) ||
        typeof paper.title !== 'string' ||
        typeof paper.abstract !== 'string'
      )
        throw new Error('Invalid paper');
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = `/p/${paper.id}`;
      link.textContent = paper.title;
      item.append(link);
      if (paper.abstract) {
        const excerpt = document.createElement('p');
        excerpt.className = 'tree-paper-excerpt';
        excerpt.textContent = paper.abstract;
        item.append(excerpt);
      }
      items.append(item);
    }
    if (signal.aborted) return;
    list.replaceChildren();
    if (items.childElementCount) list.append(items);
    else list.textContent = 'No public papers cite this question yet.';
    if (data.has_more) {
      const more = document.createElement('p');
      more.textContent = 'Showing the five newest papers. Open the campaign for the full list.';
      list.append(more);
    }
  } catch {
    if (!signal.aborted) list.textContent = 'The paper preview is unavailable. Open the campaign below, or reopen this window to retry.';
  }
}

/** Stable reading windows: dwell to open, grace period, cancellable fade. */
export function wireEvidenceWindows(root: Document = document): () => void {
  const events = new AbortController();
  const options = { signal: events.signal };
  const fadeDuration = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 400;
  let keyboardMode = true;
  root.addEventListener(
    'pointerdown',
    () => {
      keyboardMode = false;
    },
    options,
  );
  root.addEventListener(
    'keydown',
    () => {
      keyboardMode = true;
    },
    options,
  );
  const dismiss: ((restoreFocus?: boolean) => void)[] = [];
  const reposition: (() => void)[] = [];
  for (const line of root.querySelectorAll<HTMLElement>('.tree-line')) {
    const evidence = line.querySelector<HTMLDetailsElement>('.tree-evidence');
    const summary = evidence?.querySelector('summary');
    const question = line.querySelector<HTMLElement>('.tree-question, h2 a');
    const panel = evidence?.querySelector<HTMLElement>('.tree-paper-panel');
    const closeButton = evidence?.querySelector<HTMLButtonElement>('.tree-window-close');
    if (!evidence || !summary || !panel || !closeButton) continue;
    let request: AbortController | undefined;
    let spawnPoint: { x: number; y: number } | undefined;
    let showTimer: ReturnType<typeof setTimeout> | undefined;
    let leaveTimer: ReturnType<typeof setTimeout> | undefined;
    let fadeTimer: ReturnType<typeof setTimeout> | undefined;
    let overTarget = false;
    let overPanel = false;
    let activated = false;
    let suppressed = false;
    const cancelDeparture = () => {
      clearTimeout(leaveTimer);
      clearTimeout(fadeTimer);
      panel.classList.remove('is-fading');
    };
    const close = (restoreFocus = false) => {
      clearTimeout(showTimer);
      cancelDeparture();
      request?.abort();
      suppressed = true;
      activated = false;
      overTarget = false;
      overPanel = false;
      if (restoreFocus && panel.contains(root.activeElement)) summary.focus({ preventScroll: true });
      evidence.open = false;
    };
    dismiss.push(close);
    const position = () => {
      if (!evidence.open) return;
      if (window.innerWidth <= 760) {
        panel.style.left = '';
        panel.style.top = '';
        panel.style.height = '';
        panel.style.maxHeight = '';
        return;
      }
      const control = summary.getBoundingClientRect();
      const x = spawnPoint?.x ?? control.left;
      const topEdge = spawnPoint?.y ?? control.top;
      const bottomEdge = spawnPoint?.y ?? control.bottom;
      const below = window.innerHeight - bottomEdge - 28;
      const above = topEdge - 28;
      const placeBelow = below >= 220 || below >= above;
      const available = Math.max(100, placeBelow ? below : above);
      // Reserve the reading area before loading, so arriving content cannot move it.
      panel.style.height = `${Math.min(560, available)}px`;
      panel.style.maxHeight = `${Math.min(560, available)}px`;
      const box = panel.getBoundingClientRect();
      panel.style.left = `${Math.max(16, Math.min(x + (spawnPoint ? 12 : 0), window.innerWidth - box.width - 16))}px`;
      panel.style.top = `${placeBelow ? bottomEdge + 12 : Math.max(16, topEdge - box.height - 12)}px`;
    };
    reposition.push(position);
    const open = () => {
      clearTimeout(showTimer);
      cancelDeparture();
      if (suppressed || evidence.open) return;
      for (const other of dismiss) if (other !== close) other();
      evidence.open = true;
      position();
      request = new AbortController();
      void loadCampaignPapers(evidence, request.signal);
    };
    const keyboardFocused = () => keyboardMode && evidence.contains(root.activeElement);
    const scheduleDeparture = () => {
      clearTimeout(showTimer);
      cancelDeparture();
      if (!evidence.open) return;
      leaveTimer = setTimeout(() => {
        if (overTarget || overPanel || keyboardFocused()) return;
        panel.classList.add('is-fading');
        fadeTimer = setTimeout(() => {
          if (!overTarget && !overPanel && !keyboardFocused()) close();
        }, fadeDuration);
      }, 1200);
    };
    for (const target of [question, summary]) {
      if (!target) continue;
      target.addEventListener(
        'pointerenter',
        (event) => {
          if (event.pointerType !== 'mouse') return;
          overTarget = true;
          suppressed = false;
          clearTimeout(showTimer);
          cancelDeparture();
          if (evidence.open) return;
          spawnPoint = { x: event.clientX, y: event.clientY };
          showTimer = setTimeout(open, 300);
        },
        options,
      );
      target.addEventListener(
        'pointerleave',
        (event) => {
          if (event.pointerType !== 'mouse') return;
          overTarget = false;
          scheduleDeparture();
        },
        options,
      );
    }
    panel.addEventListener(
      'pointerenter',
      (event) => {
        if (event.pointerType !== 'mouse') return;
        overPanel = true;
        cancelDeparture();
      },
      options,
    );
    panel.addEventListener(
      'pointerleave',
      (event) => {
        if (event.pointerType !== 'mouse') return;
        overPanel = false;
        scheduleDeparture();
      },
      options,
    );
    evidence.addEventListener(
      'focusin',
      (event) => {
        if (keyboardMode && !evidence.open) spawnPoint = undefined;
        if (!(event.relatedTarget instanceof Node) || !evidence.contains(event.relatedTarget)) suppressed = false;
        open();
      },
      options,
    );
    evidence.addEventListener('focusout', scheduleDeparture, options);
    summary.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        if (evidence.open && activated) close();
        else {
          suppressed = false;
          open();
          activated = true;
        }
      },
      options,
    );
    evidence.dataset.windowReady = 'true';
    closeButton.hidden = false;
    closeButton.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        close(true);
      },
      options,
    );
  }
  root.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') for (const close of dismiss) close(true);
    },
    options,
  );
  root.addEventListener(
    'click',
    (event) => {
      if (event.target instanceof Element && !event.target.closest('.tree-line')) for (const close of dismiss) close();
    },
    options,
  );
  // Only a viewport resize can reposition an open window, never pointer movement or scrolling.
  window.addEventListener(
    'resize',
    () => {
      for (const position of reposition) position();
    },
    options,
  );
  return () => {
    events.abort();
    for (const close of dismiss) close();
  };
}

export function wireTreeDensity(root: Document = document): () => void {
  const events = new AbortController();
  for (const control of root.querySelectorAll<HTMLButtonElement>('[data-tree-density]')) {
    const tree = control.closest<HTMLElement>('.campaign-directory, .campaign-map');
    if (!tree) continue;
    control.hidden = false;
    control.addEventListener(
      'click',
      () => {
        const compact = tree.classList.toggle('titles-only');
        control.setAttribute('aria-pressed', String(compact));
        control.textContent = compact ? 'Show descriptions' : 'Minimize to titles';
      },
      { signal: events.signal },
    );
  }
  return () => events.abort();
}
wireEvidenceWindows();
wireTreeDensity();
wirePromptPacks();
