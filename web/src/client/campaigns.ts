/** Load only when a reader opens a preview; use text nodes for catalog content. */
export async function loadCampaignPapers(evidence: HTMLDetailsElement, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<void> {
  const id = evidence.dataset.campaignId;
  const list = evidence.querySelector<HTMLElement>('.tree-paper-list');
  if (!id || !/^[0-9a-f]{64}$/.test(id) || !list) return;
  list.textContent = 'Loading citing papers…';
  const allPapers = document.createElement('a');
  allPapers.href = `/p/${id}#cited-by`;
  allPapers.textContent = 'View all citing papers';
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
    else list.textContent = 'No public papers cite this campaign or its subcampaigns yet.';
    if (data.has_more) {
      const more = document.createElement('p');
      more.append('Showing the five newest papers. ', allPapers);
      list.append(more);
    }
  } catch {
    if (!signal.aborted) list.replaceChildren('The paper preview is unavailable. ', allPapers);
  }
}

/** Stable reading windows: dwell to open, grace period, cancellable fade. */
export function wireEvidenceWindows(root: Document = document): () => void {
  const events = new AbortController();
  const options = { signal: events.signal };
  const fadeDuration = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 120;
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
  const dismiss = new Map<HTMLDetailsElement, (restoreFocus?: boolean) => void>();
  const reposition: (() => void)[] = [];
  for (const line of root.querySelectorAll<HTMLElement>('.tree-line')) {
    const evidence = line.querySelector<HTMLDetailsElement>('.tree-evidence');
    const summary = evidence?.querySelector('summary');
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
    const cancelDeparture = () => {
      clearTimeout(leaveTimer);
      clearTimeout(fadeTimer);
      panel.classList.remove('is-fading');
    };
    const close = (restoreFocus = false) => {
      clearTimeout(showTimer);
      cancelDeparture();
      request?.abort();
      activated = false;
      overTarget = false;
      overPanel = false;
      if (restoreFocus && panel.contains(root.activeElement)) summary.focus({ preventScroll: true });
      evidence.open = false;
    };
    dismiss.set(evidence, close);
    const position = () => {
      if (!evidence.open) return;
      if (window.innerWidth <= 760) {
        panel.style.left = '';
        panel.style.top = '';
        panel.style.bottom = '';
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
      panel.style.maxHeight = `${Math.min(440, available)}px`;
      const box = panel.getBoundingClientRect();
      panel.style.left = `${Math.max(16, Math.min(x + (spawnPoint ? 12 : 0), window.innerWidth - box.width - 16))}px`;
      // Anchor the near edge so the panel can grow away from the control.
      panel.style.top = placeBelow ? `${bottomEdge + 12}px` : 'auto';
      panel.style.bottom = placeBelow ? 'auto' : `${window.innerHeight - topEdge + 12}px`;
    };
    reposition.push(position);
    const open = () => {
      clearTimeout(showTimer);
      cancelDeparture();
      if (evidence.open) return;
      for (const other of dismiss.values()) if (other !== close) other();
      evidence.open = true;
      position();
      request = new AbortController();
      void loadCampaignPapers(evidence, request.signal);
    };
    const keyboardFocused = () => keyboardMode && evidence.contains(root.activeElement);
    const scheduleDeparture = () => {
      clearTimeout(showTimer);
      cancelDeparture();
      if (!evidence.open || activated) return;
      leaveTimer = setTimeout(() => {
        if (overTarget || overPanel || keyboardFocused()) return;
        panel.classList.add('is-fading');
        fadeTimer = setTimeout(() => {
          if (!overTarget && !overPanel && !keyboardFocused()) close();
        }, fadeDuration);
      }, 350);
    };
    summary.addEventListener(
      'pointerenter',
      (event) => {
        if (event.pointerType !== 'mouse') return;
        overTarget = true;
        clearTimeout(showTimer);
        cancelDeparture();
        if (evidence.open) return;
        spawnPoint = { x: event.clientX, y: event.clientY };
        showTimer = setTimeout(open, 300);
      },
      options,
    );
    summary.addEventListener(
      'pointerleave',
      (event) => {
        if (event.pointerType !== 'mouse') return;
        overTarget = false;
        scheduleDeparture();
      },
      options,
    );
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
    evidence.addEventListener('focusin', cancelDeparture, options);
    evidence.addEventListener('focusout', scheduleDeparture, options);
    summary.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        if (evidence.open && activated) close();
        else {
          if (!evidence.open) spawnPoint = undefined;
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
      if (event.key === 'Escape') for (const close of dismiss.values()) close(true);
    },
    options,
  );
  root.addEventListener(
    'click',
    (event) => {
      if (!(event.target instanceof Node)) return;
      for (const [evidence, close] of dismiss) if (!evidence.contains(event.target)) close();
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
    for (const close of dismiss.values()) close();
  };
}

export function wireTreeDensity(root: Document = document): () => void {
  const events = new AbortController();
  for (const control of root.querySelectorAll<HTMLButtonElement>('[data-tree-density]')) {
    const tree = control.closest<HTMLElement>('.campaign-directory, .campaign-map');
    if (!tree) continue;
    const syncControl = () => {
      const compact = tree.classList.contains('titles-only');
      control.setAttribute('aria-pressed', String(compact));
      control.title = compact ? 'Show descriptions' : 'Hide descriptions';
    };
    syncControl();
    control.hidden = false;
    control.addEventListener(
      'click',
      () => {
        tree.classList.toggle('titles-only');
        syncControl();
      },
      { signal: events.signal },
    );
  }
  return () => events.abort();
}
/** Without scripts every tree is listed in turn; with them, tabs show one tree at a time. */
export function wireTreeViews(root: Document = document): () => void {
  const events = new AbortController();
  for (const tablist of root.querySelectorAll<HTMLElement>('.tree-view-tabs')) {
    const tabs = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const panel = (tab: HTMLButtonElement) => root.getElementById(tab.getAttribute('aria-controls') ?? '');
    if (tabs.length < 2 || tabs.some((tab) => !panel(tab))) continue;
    const select = (chosen: HTMLButtonElement, focus: boolean) => {
      for (const tab of tabs) {
        const active = tab === chosen;
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
        const view = panel(tab);
        if (view) view.hidden = !active;
      }
      if (focus) chosen.focus();
    };
    select(tabs.find((tab) => tab.getAttribute('aria-selected') === 'true') ?? (tabs[0] as HTMLButtonElement), false);
    tablist.hidden = false;
    tablist.closest('.campaign-map')?.classList.add('tree-views-tabbed');
    for (const [index, tab] of tabs.entries()) {
      tab.addEventListener('click', () => select(tab, false), { signal: events.signal });
      tab.addEventListener(
        'keydown',
        (event) => {
          const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
          const target =
            event.key === 'Home'
              ? tabs[0]
              : event.key === 'End'
                ? tabs.at(-1)
                : step
                  ? tabs[(index + step + tabs.length) % tabs.length]
                  : undefined;
          if (!target) return;
          event.preventDefault();
          select(target, true);
        },
        { signal: events.signal },
      );
    }
  }
  return () => events.abort();
}
wireEvidenceWindows();
wireTreeDensity();
wireTreeViews();
