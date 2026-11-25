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

const dismiss: (() => void)[] = [];
for (const line of document.querySelectorAll<HTMLElement>('.tree-line')) {
  const evidence = line.querySelector<HTMLDetailsElement>('.tree-evidence');
  const summary = evidence?.querySelector('summary');
  if (!evidence || !summary) continue;
  let pinned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    clearTimeout(timer);
    pinned = false;
    evidence.open = false;
  };
  dismiss.push(close);
  const open = () => {
    clearTimeout(timer);
    for (const other of dismiss) if (other !== close) other();
    evidence.open = true;
  };
  line.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'mouse') open();
  });
  line.addEventListener('pointerleave', () => {
    timer = setTimeout(() => {
      if (!pinned && !evidence.contains(document.activeElement)) evidence.open = false;
    }, 180);
  });
  evidence.addEventListener('focusin', open);
  evidence.addEventListener('focusout', () => {
    timer = setTimeout(() => {
      if (!pinned && !evidence.contains(document.activeElement) && !line.matches(':hover')) evidence.open = false;
    }, 0);
  });
  summary.addEventListener('click', (event) => {
    event.preventDefault();
    pinned = !pinned;
    if (pinned) open();
    else close();
  });
}
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') for (const close of dismiss) close();
});
document.addEventListener('click', (event) => {
  if (event.target instanceof Element && !event.target.closest('.tree-line')) for (const close of dismiss) close();
});
