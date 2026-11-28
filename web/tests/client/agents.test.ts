// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wireResearchLaunch } from '../../src/client/agents.ts';
import { launchResearchDialog, launchResearchLink, researcherPrompt } from '../../src/html/contribution.ts';

const origin = 'https://sciscape.test';
const launch = () => document.querySelector<HTMLAnchorElement>('[data-research-launch]');
const dialog = () => document.querySelector<HTMLDialogElement>('#research-launch');
const copy = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  copy.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
  document.body.innerHTML = launchResearchLink('contribute-prompt').value + launchResearchDialog(origin).value;
  const modal = dialog();
  if (!modal) throw new Error('Missing research dialog');
  Object.defineProperty(modal, 'showModal', {
    value: () => {
      modal.open = true;
    },
  });
  wireResearchLaunch(document);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('research launch prompt', () => {
  it('opens the dialog and copies the displayed prompt on the same click', async () => {
    const action = new MouseEvent('click', { cancelable: true });
    launch()?.dispatchEvent(action);
    expect(action.defaultPrevented).toBe(true);
    expect(dialog()?.open).toBe(true);
    expect(copy).toHaveBeenCalledExactlyOnceWith(researcherPrompt(origin));
    await vi.waitFor(() => expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe('Prompt copied'));
  });

  it('selects the prompt if automatic copying fails and lets the reader retry', async () => {
    copy.mockRejectedValueOnce(new Error('Clipboard blocked'));
    launch()?.click();
    const textarea = dialog()?.querySelector('textarea');
    await vi.waitFor(() => expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe('Copy the selected prompt.'));
    expect(document.activeElement).toBe(textarea);
    expect(textarea?.selectionStart).toBe(0);
    expect(textarea?.selectionEnd).toBe(textarea?.value.length);
    dialog()?.querySelector<HTMLButtonElement>('[data-research-copy]')?.click();
    await vi.waitFor(() => expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe('Prompt copied'));
  });
});
