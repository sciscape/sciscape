/** Enhance the server-rendered outline; all content remains available without JS. */
for (const [index, button] of document.querySelectorAll<HTMLButtonElement>('.tree-toggle').entries()) {
  const item = button.closest('.tree-item');
  const descendants = item?.querySelector<HTMLElement>(':scope > .tree-descendants');
  if (!descendants) continue;
  descendants.id = `campaign-branch-${index}`;
  button.setAttribute('aria-controls', descendants.id);
  const title = item?.querySelector('.tree-node-title')?.textContent ?? '';
  button.hidden = false;
  button.addEventListener('click', () => {
    descendants.hidden = !descendants.hidden;
    button.setAttribute('aria-expanded', String(!descendants.hidden));
    button.setAttribute('aria-label', `${descendants.hidden ? 'Expand' : 'Collapse'} branch: ${title}`);
    button.textContent = descendants.hidden ? '+' : '−';
  });
}

/** Window-like previews: mouse dwell, keyboard focus, and explicit touch toggles. */
export function wireEvidenceWindows(root: Document = document): () => void {
  const events = new AbortController();
  const options = { signal: events.signal };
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
    const panel = evidence?.querySelector<HTMLElement>('.tree-paper-panel');
    const closeButton = evidence?.querySelector<HTMLButtonElement>('.tree-window-close');
    if (!evidence || !summary || !panel || !closeButton) continue;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let hover = false;
    let activated = false;
    let suppressed = false;
    const close = (restoreFocus = false) => {
      clearTimeout(timer);
      suppressed = true;
      activated = false;
      if (restoreFocus && panel.contains(root.activeElement)) summary.focus({ preventScroll: true });
      evidence.open = false;
    };
    dismiss.push(close);
    const position = () => {
      if (!evidence.open) return;
      if (window.innerWidth <= 760) {
        panel.style.left = '';
        panel.style.top = '';
        return;
      }
      const anchor = summary.getBoundingClientRect();
      const box = panel.getBoundingClientRect();
      const left = Math.max(16, Math.min(anchor.right - box.width, window.innerWidth - box.width - 16));
      const below = anchor.bottom + 8;
      const top = below + box.height <= window.innerHeight - 16 ? below : Math.max(16, anchor.top - box.height - 8);
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
    };
    reposition.push(position);
    const open = () => {
      clearTimeout(timer);
      if (suppressed) return;
      for (const other of dismiss) if (other !== close) other();
      evidence.open = true;
      position();
    };
    const keyboardFocused = () => keyboardMode && evidence.contains(root.activeElement);
    line.addEventListener(
      'pointerenter',
      (event) => {
        if (event.pointerType !== 'mouse') return;
        hover = true;
        suppressed = false;
        open();
      },
      options,
    );
    line.addEventListener(
      'pointerleave',
      (event) => {
        if (event.pointerType !== 'mouse') return;
        hover = false;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (!hover && !keyboardFocused()) close();
        }, 700);
      },
      options,
    );
    panel.addEventListener(
      'pointerenter',
      () => {
        hover = true;
        clearTimeout(timer);
      },
      options,
    );
    evidence.addEventListener(
      'focusin',
      (event) => {
        if (!(event.relatedTarget instanceof Node) || !evidence.contains(event.relatedTarget)) suppressed = false;
        open();
      },
      options,
    );
    evidence.addEventListener(
      'focusout',
      () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (!hover && !evidence.contains(root.activeElement)) close();
        }, 700);
      },
      options,
    );
    summary.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        // Pointer/focus entry may already have opened the preview. Activation keeps
        // it available; a second touch on an open preview closes it.
        if (evidence.open && activated) {
          close();
        } else {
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
  window.addEventListener(
    'resize',
    () => {
      for (const position of reposition) position();
    },
    options,
  );
  window.addEventListener(
    'scroll',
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
wireEvidenceWindows();
