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
  for (const action of root.querySelectorAll<HTMLButtonElement>('button[data-copy-url]:not([data-copy-wired])')) {
    action.dataset.copyWired = '1';
    const title = action.title;
    let copying = false;
    let resetTimer: ReturnType<typeof setTimeout> | undefined;
    const reset = (): void => {
      clearTimeout(resetTimer);
      action.classList.remove('is-copied');
      action.title = title;
    };
    action.addEventListener('click', async () => {
      const url = action.dataset.copyUrl;
      if (!url || copying || action.disabled) return;
      copying = true;
      const status = copyStatus();
      status.textContent = '';
      try {
        await navigator.clipboard.writeText(url);
        clearTimeout(resetTimer);
        action.classList.add('is-copied');
        action.title = 'Link copied';
        status.textContent = 'Link copied';
        resetTimer = setTimeout(reset, 2000);
      } catch {
        reset();
        status.textContent = 'Automatic copy unavailable';
        window.prompt('Copy this publication link:', url);
      } finally {
        copying = false;
      }
    });
  }
}
