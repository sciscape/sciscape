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
  {
    page: 'homepage',
    trigger: launchResearchLink('contribute-prompt'),
    text: researcherPrompt(origin),
    campaign: undefined,
    command: '/sci:research',
  },
  {
    page: 'campaign',
    trigger: launchResearchButton('Copy contribution prompt'),
    text: researcherPrompt(origin, { title: 'Open gait research', url: `${origin}/p/${id}`, id, hasWorkflows: false }),
    campaign: id,
    command: '/sci:research --campaign aaaaaaaaaaaa',
  },
])('$page research prompt', ({ trigger, text, campaign, command }) => {
  beforeEach(() => {
    copy.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText: copy } });
    document.body.innerHTML = trigger.value + launchResearchDialog(text, campaign).value;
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

  it('opens on the Claude Code plugin tab and switches to the prompt', () => {
    const tabs = [...(dialog()?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
    const panel = (tab: HTMLButtonElement | undefined) => document.getElementById(tab?.getAttribute('aria-controls') ?? '');
    expect(tabs.map((tab) => [tab.textContent, tab.getAttribute('aria-selected')])).toEqual([
      ['Claude Code plugin', 'true'],
      ['Copy a prompt', 'false'],
    ]);
    expect(panel(tabs[0])?.querySelector('.research-launch-commands')?.textContent).toBe(
      `/plugin marketplace add sciscape/skills\n/plugin install sci@sciscape\n${command}`,
    );
    const guide = panel(tabs[0])?.querySelector('a');
    expect(guide?.getAttribute('href')).toBe('https://github.com/sciscape/skills#install');
    expect(guide?.getAttribute('rel')).toBe('noopener');
    expect(panel(tabs[1])?.hidden).toBe(true);
    launch()?.click();
    expect(copy).toHaveBeenCalledExactlyOnceWith(text);
    expect(panel(tabs[0])?.hidden).toBe(false);
    tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(document.activeElement).toBe(tabs[1]);
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
    expect(panel(tabs[0])?.hidden).toBe(true);
    expect(panel(tabs[1])?.contains(copyButton() ?? null)).toBe(true);
    expect(panel(tabs[1])?.hidden).toBe(false);
    tabs[0]?.click();
    expect(panel(tabs[1])?.hidden).toBe(true);
  });

  it('selects the prompt if automatic copying fails and lets the reader retry', async () => {
    copy.mockRejectedValueOnce(new Error('Clipboard blocked'));
    launch()?.click();
    const prompt = dialog()?.querySelector('.research-launch-box');
    await vi.waitFor(() => expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe('Copy the selected prompt.'));
    expect(document.activeElement).toBe(prompt);
    expect(document.getElementById('research-launch-prompt')?.hidden).toBe(false);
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
    modal?.querySelector('.research-launch-box')?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    modal?.click();
    expect(modal?.open).toBe(true);
    modal?.dispatchEvent(new Event('pointerdown'));
    modal?.click();
    expect(modal?.open).toBe(false);
    expect(copyButton()?.classList.contains('is-copied')).toBe(false);
  });
});
