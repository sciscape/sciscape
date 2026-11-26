/** Copy the catalog's canonical 12-character publication-prefix link. */
function copyStatus(): HTMLElement {
  let status = document.getElementById('copy-link-status');
  if (!status) {
    status = document.createElement('span');
    status.id = 'copy-link-status';
    status.className = 'sr-only';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    document.body.append(status);
  }
  return status;
}

export function wireCopyLinks(root: ParentNode): void {
  for (const action of root.querySelectorAll<HTMLButtonElement>('button:is([data-copy-url], [data-copy-prompt]):not([data-copy-wired])')) {
    action.dataset.copyWired = '1';
    const title = action.title;
    let copying = false;
    let resetTimer: ReturnType<typeof setTimeout> | undefined;
    const reset = (): void => {
      clearTimeout(resetTimer);
      action.classList.remove('is-copied');
      action.title = action.dataset.copyTitle ?? title;
    };
    action.addEventListener('click', async () => {
      const prompt = action.dataset.copyPrompt;
      const text = prompt ?? action.dataset.copyUrl;
      if (!text || copying || action.disabled) return;
      copying = true;
      const status = copyStatus();
      status.textContent = '';
      try {
        await navigator.clipboard.writeText(text);
        clearTimeout(resetTimer);
        action.classList.add('is-copied');
        action.title = prompt ? 'Prompt copied' : 'Link copied';
        status.textContent = action.title;
        resetTimer = setTimeout(reset, 2000);
      } catch {
        reset();
        status.textContent = 'Automatic copy unavailable';
        window.prompt(prompt ? 'Copy this contribution prompt:' : 'Copy this publication link:', text);
      } finally {
        copying = false;
      }
    });
  }
}

/** Use a fresh, global prefix lookup, including lookup-only publications. Never guess uniqueness. */
export async function shortenPublicationUrl(id: string, view: 'p' | 'pdf' = 'p'): Promise<void> {
  try {
    const response = await fetch(`/api/publications/${id}/short-link`, { cache: 'no-store' });
    if (!response.ok) return;
    const result = (await response.json()) as { path?: unknown };
    const prefix = id.slice(0, 12);
    if (result.path !== `/p/${prefix}` || location.pathname !== `/${view}/${id}`) return;
    const shortPath = `/${view}/${prefix}`;
    const url = new URL(location.href);
    url.pathname = shortPath;
    history.replaceState(history.state, '', url);
    if (view !== 'p') return;
    for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-copy-url]')) {
      if (button.dataset.copyUrl !== `${location.origin}/p/${id}`) continue;
      button.dataset.copyUrl = `${location.origin}${shortPath}`;
      button.dataset.copyTitle = 'Copy short publication link';
      if (!button.classList.contains('is-copied')) button.title = 'Copy short publication link';
    }
  } catch {
    // A failed or ambiguous lookup leaves the complete, reliable URL in place.
  }
}
