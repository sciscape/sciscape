/** Copy the displayed shell text, preserving explicit continuation lines. */
export function wireCopyCommands(root: ParentNode): void {
  for (const button of root.querySelectorAll<HTMLButtonElement>('button[data-copy-command]:not([data-copy-wired])')) {
    const code = document.getElementById(button.dataset.copyCommand ?? '');
    if (!code) continue;
    button.dataset.copyWired = '1';
    button.hidden = false;
    let copying = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    button.addEventListener('click', async () => {
      if (copying) return;
      copying = true;
      const text = code.textContent ?? '';
      const status = document.getElementById('command-copy-status');
      if (status) status.textContent = '';
      try {
        await navigator.clipboard.writeText(text);
        button.dataset.copied = 'true';
        button.title = 'Copied';
        if (status) status.textContent = 'Command copied';
        clearTimeout(timer);
        timer = setTimeout(() => {
          delete button.dataset.copied;
          button.title = 'Copy command';
        }, 2000);
      } catch {
        clearTimeout(timer);
        delete button.dataset.copied;
        button.title = 'Copy command';
        code.closest('pre')?.focus();
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        if (status) status.textContent = 'Command selected. Press Ctrl+C or Cmd+C to copy.';
      } finally {
        copying = false;
      }
    });
  }
}
