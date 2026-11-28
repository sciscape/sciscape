import { wireCopyLinks } from './copy-link.ts';

export function wireResearchLaunch(root: Document): void {
  const dialog = root.querySelector<HTMLDialogElement>('#research-launch');
  const prompt = dialog?.querySelector('textarea');
  const status = dialog?.querySelector('[role="status"]');
  if (!dialog || typeof dialog.showModal !== 'function' || !prompt || !status) return;

  let copying = false;
  const copyPrompt = async (): Promise<void> => {
    if (copying) return;
    copying = true;
    status.textContent = '';
    try {
      await navigator.clipboard.writeText(prompt.value);
      status.textContent = 'Prompt copied';
    } catch {
      status.textContent = 'Copy the selected prompt.';
      if (dialog.open) {
        prompt.focus();
        prompt.select();
      }
    } finally {
      copying = false;
    }
  };

  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[data-research-launch]')) {
    link.addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (!dialog.open) dialog.showModal();
      void copyPrompt();
    });
  }
  dialog.querySelector('[data-research-copy]')?.addEventListener('click', () => void copyPrompt());
}

wireCopyLinks(document);
wireResearchLaunch(document);
