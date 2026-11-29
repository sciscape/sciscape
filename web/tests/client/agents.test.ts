// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wireResearchLaunch } from '../../src/client/agents.ts';
import { launchResearchButton, launchResearchDialog, launchResearchLink, researcherPrompt } from '../../src/html/contribution.ts';

const origin = 'https://sciscape.test';
const launch = () => document.querySelector<HTMLElement>('[data-research-launch]');
const dialog = () => document.querySelector<HTMLDialogElement>('#research-launch');
const copyButton = () => dialog()?.querySelector<HTMLButtonElement>('[data-research-copy]');
const copy = vi.fn<(text: string) => Promise<void>>();

afterEach(() => {
  vi.unstubAllGlobals();
});

const id = 'a'.repeat(64);
describe.each([
  { page: 'homepage', trigger: launchResearchLink('contribute-prompt'), text: researcherPrompt(origin) },
  {
    page: 'campaign',
    trigger: launchResearchButton('Copy contribution prompt'),
    text: researcherPrompt(origin, { title: 'Open gait research', url: `${origin}/p/${id}`, id, hasWorkflows: false }),
  },
])('$page research prompt', ({ trigger, text }) => {
  beforeEach(() => {
    copy.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
    document.body.innerHTML = trigger.value + launchResearchDialog(text).value;
    const modal = dialog();
    if (!modal) throw new Error('Missing research dialog');
    Object.defineProperty(modal, 'showModal', {
      value: () => {
        modal.open = true;
      },
    });
    Object.defineProperty(modal, 'close', {
      value: () => {
        modal.open = false;
        modal.dispatchEvent(new Event('close'));
      },
    });
    wireResearchLaunch(document);
  });

  it('opens and copies the prompt while the copy icon stays in its normal state', async () => {
    const action = new MouseEvent('click', { cancelable: true });
    launch()?.dispatchEvent(action);
    expect(action.defaultPrevented).toBe(true);
    expect(dialog()?.open).toBe(true);
    expect(copy).toHaveBeenCalledExactlyOnceWith(text);
    await vi.waitFor(() => expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe('Prompt copied'));
    expect(copyButton()?.classList.contains('is-copied')).toBe(false);
  });

  it('selects the prompt if automatic copying fails and lets the reader retry', async () => {
    copy.mockRejectedValueOnce(new Error('Clipboard blocked'));
    launch()?.click();
    const prompt = dialog()?.querySelector('pre');
    await vi.waitFor(() => expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe('Copy the selected prompt.'));
    expect(document.activeElement).toBe(prompt);
    expect(document.getSelection()?.toString()).toBe(text);
    expect(copyButton()?.classList.contains('is-copied')).toBe(false);
    copyButton()?.click();
    await vi.waitFor(() => expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe('Prompt copied'));
    expect(copyButton()?.classList.contains('is-copied')).toBe(true);
  });

  it('dismisses the prompt on a backdrop click and keeps it open while selecting text', async () => {
    launch()?.click();
    await vi.waitFor(() => expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe('Prompt copied'));
    copyButton()?.click();
    await vi.waitFor(() => expect(copyButton()?.classList.contains('is-copied')).toBe(true));
    const modal = dialog();
    modal?.querySelector('pre')?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    modal?.click();
    expect(modal?.open).toBe(true);
    modal?.dispatchEvent(new Event('pointerdown'));
    modal?.click();
    expect(modal?.open).toBe(false);
    expect(copyButton()?.classList.contains('is-copied')).toBe(false);
  });
});
