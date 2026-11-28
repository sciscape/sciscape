import { copyFeedback, wireCopyLinks } from './copy-link.ts';

export function wireResearchLaunch(root: Document): void {
  const dialog = root.querySelector<HTMLDialogElement>('#research-launch');
  const prompt = dialog?.querySelector('pre');
  const text = prompt?.textContent;
  const status = dialog?.querySelector('[role="status"]');
  const copyButton = dialog?.querySelector<HTMLButtonElement>('[data-research-copy]');
  if (!dialog || typeof dialog.showModal !== 'function' || !prompt || !text || !status || !copyButton) return;

  const feedback = copyFeedback(copyButton);
  let copying = false;
  const copyPrompt = async (showCheckmark = false): Promise<void> => {
    if (copying) return;
    copying = true;
    status.textContent = '';
    try {
      await navigator.clipboard.writeText(text);
      if (showCheckmark) feedback.show('Prompt copied');
      status.textContent = 'Prompt copied';
    } catch {
      feedback.reset();
      status.textContent = 'Copy the selected prompt.';
      if (dialog.open) {
        prompt.focus();
        root.getSelection()?.selectAllChildren(prompt);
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
  copyButton.addEventListener('click', () => void copyPrompt(true));
  dialog.addEventListener('close', feedback.reset);

  let pressedBackdrop = false;
  dialog.addEventListener('pointerdown', (event) => {
    pressedBackdrop = event.target === dialog;
  });
  dialog.addEventListener('click', (event) => {
    if (pressedBackdrop && event.target === dialog) dialog.close();
    pressedBackdrop = false;
  });
}

wireCopyLinks(document);
wireResearchLaunch(document);
