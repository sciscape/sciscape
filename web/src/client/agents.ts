import { copyFeedback, wireCopyLinks } from './copy-link.ts';

export function wireResearchLaunch(root: Document): void {
  const dialog = root.querySelector<HTMLDialogElement>('#research-launch');
  const prompt = dialog?.querySelector<HTMLElement>('.research-launch-box');
  const text = prompt?.textContent;
  const status = dialog?.querySelector('[role="status"]');
  const copyButton = dialog?.querySelector<HTMLButtonElement>('[data-research-copy]');
  if (!dialog || typeof dialog.showModal !== 'function' || !prompt || !text || !status || !copyButton) return;

  const tabs = [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const selectTab = (selected: HTMLButtonElement | undefined): void => {
    if (!selected) return;
    for (const tab of tabs) {
      const on = tab === selected;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      const panel = dialog.querySelector<HTMLElement>(`#${tab.getAttribute('aria-controls')}`);
      if (panel) panel.hidden = !on;
    }
  };
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      selectTab(next);
      next?.focus();
    });
  }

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
        selectTab(tabs.find((tab) => tab.getAttribute('aria-controls') === prompt.parentElement?.id));
        prompt.focus();
        root.getSelection()?.selectAllChildren(prompt);
      }
    } finally {
      copying = false;
    }
  };

  for (const trigger of root.querySelectorAll<HTMLElement>('[data-research-launch]')) {
    trigger.addEventListener('click', (event) => {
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
