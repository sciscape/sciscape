// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contributorAccount, searchSuggestions, wireSearch } from '../../src/client/search.ts';

describe('search suggestions', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    document.body.replaceChildren();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('does not guess between providers that have the same contributor handle', () => {
    document.body.innerHTML = `<section class="contributors"><a class="contributor-name" href="/?account=github%3Aresearcher"></a><a class="contributor-name" href="/?account=huggingface%3Aresearcher"></a></section>`;
    expect(contributorAccount('researcher')).toBeNull();
    expect(contributorAccount('unknown')).toBeNull();
  });

  it('offers explicit text, subject, and domain interpretations for ambiguous input', () => {
    expect(searchSuggestions('neuro')).toContainEqual({
      label: 'Neurons and Cognition',
      kind: 'Subject · q-bio.NC',
      field: 'subject',
      value: 'arxiv:q-bio.NC',
    });
    expect(
      searchSuggestions('cs.AI')
        .filter((s) => s.field === 'account')
        .map((s) => s.value),
    ).toEqual(['domain:cs.ai', 'huggingface:cs.AI']);
    expect(
      searchSuggestions('machine learning')
        .filter((s) => s.field === 'subject')
        .map((s) => s.value),
    ).toEqual(['arxiv:cs.LG', 'arxiv:stat.ML']);
  });
  it('limits broad subject suggestions and keeps both account providers near the top', () => {
    expect(searchSuggestions('phy').slice(0, 4)).toMatchObject([
      { field: 'q' },
      { field: 'subject', value: 'arxiv:math.MP' },
      { field: 'account', value: 'github:phy' },
      { field: 'account', value: 'huggingface:phy' },
    ]);
    expect(searchSuggestions('physics').filter((suggestion) => suggestion.field === 'subject')).toHaveLength(2);
  });

  it('matches subject identifiers and their parts case-insensitively', () => {
    for (const query of ['AI', 'ai', 'cs.ai', 'arxiv:cs.AI', 'artificial intelligence']) {
      expect(
        searchSuggestions(query)
          .filter((s) => s.field === 'subject')
          .map((s) => s.value),
      ).toContain('arxiv:cs.AI');
    }
    expect(
      searchSuggestions('NC')
        .filter((s) => s.field === 'subject')
        .map((s) => s.value),
    ).toContain('arxiv:q-bio.NC');
  });
  it('offers publisher and tag interpretations while keeping text search first', () => {
    expect(searchSuggestions('AZAHO.ORG')[1]).toMatchObject({ field: 'account', value: 'domain:azaho.org' });
    const key = 'wQDucupjyU0oPIM6Wc6oyYOayDfL98k7mxs_86n-LSM';
    expect(searchSuggestions(key)[1]).toMatchObject({ field: 'key', value: key });
    expect(searchSuggestions('some arbitrary publication title')).toEqual([
      {
        label: 'Search for “some arbitrary publication title”',
        kind: 'Text search',
        field: 'q',
        value: 'some arbitrary publication title',
      },
      { label: 'some arbitrary publication title', kind: 'Publisher', field: 'publisher', value: 'some arbitrary publication title' },
      { label: 'some arbitrary publication title', kind: 'Keyword', field: 'tag', value: 'some arbitrary publication title' },
    ]);
    expect(searchSuggestions('')).toEqual([]);
  });

  it('disambiguates a handle by provider and preserves Hugging Face spelling', () => {
    const plain = searchSuggestions('TestLab');
    const mention = searchSuggestions('@TestLab');
    expect(plain[0]?.field).toBe('q');
    expect(mention[0]?.field).toBe('q');
    const accountOptions = plain.filter((s) => s.field === 'account');
    expect(accountOptions).toEqual([
      { label: '@testlab', kind: 'GitHub', field: 'account', value: 'github:testlab', accountType: 'github' },
      { label: '@TestLab', kind: 'Hugging Face', field: 'account', value: 'huggingface:TestLab', accountType: 'huggingface' },
    ]);
    const chatgpt = {
      label: '@testlab',
      kind: 'ChatGPT',
      field: 'account',
      value: 'domain:sci.testlab.chatgpt.site',
      accountType: 'chatgpt',
    };
    expect(mention.filter((s) => s.field === 'account')).toEqual([...accountOptions, chatgpt]);
    expect(searchSuggestions('ChatGPT:@TestLab')).toEqual([chatgpt]);
    expect(searchSuggestions('ChatGPT:TestLab')).toEqual([chatgpt]);
    expect(searchSuggestions('ChatGPT:@@TestLab').some((suggestion) => suggestion.field === 'account')).toBe(false);
    expect(searchSuggestions('sci.testlab.chatgpt.site')).toContainEqual(chatgpt);
    expect(
      searchSuggestions('@Test_Lab')
        .slice(1)
        .map((s) => s.value),
    ).toEqual(['huggingface:Test_Lab']);
    expect(searchSuggestions('hf:@TestLab')).toEqual([
      { label: '@TestLab', kind: 'Hugging Face', field: 'account', value: 'huggingface:TestLab', accountType: 'huggingface' },
    ]);
    expect(searchSuggestions('@Test..Lab').map((s) => s.field)).toEqual(['q']);
  });

  it.each([
    'github:TestLab',
    'github:@TestLab',
    'https://github.com/TestLab',
    'github.com/TestLab/',
    'https://github.com/TestLab?tab=repositories',
  ])('recognizes an explicit GitHub account in %s', (input) => {
    expect(searchSuggestions(input)).toEqual([
      { label: '@testlab', kind: 'GitHub', field: 'account', value: 'github:testlab', accountType: 'github' },
    ]);
  });

  it('keeps repository URLs and lookalike hosts as text and preserves Hugging Face case', () => {
    for (const input of [
      'https://github.com/TestLab/research',
      'https://github.com.evil.example/TestLab',
      'https://other.example/TestLab',
    ]) {
      expect(searchSuggestions(input)[0]).toMatchObject({ field: 'q', value: input });
    }
    for (const input of ['hf:TestLab', 'huggingface:TestLab', 'https://huggingface.co/TestLab']) {
      expect(searchSuggestions(input)).toEqual([
        { label: '@TestLab', kind: 'Hugging Face', field: 'account', value: 'huggingface:TestLab', accountType: 'huggingface' },
      ]);
    }
  });

  it('keeps other filters when selecting a publisher or adding a tag', () => {
    document.body.innerHTML =
      '<form id="filters"><input id="search" name="q"><input type="hidden" name="publisher" value="Old name"><input type="hidden" name="subject" value="custom:topic"><input type="hidden" name="account" value="domain:lab.example"><input type="hidden" name="tag" value="existing"><input name="sort" value="rated"><input name="range" value="7d"><div id="search-suggestions" hidden></div></form>';
    const form = document.querySelector('form');
    const input = document.querySelector<HTMLInputElement>('#search');
    if (!form || !input) throw new Error('Missing search form');
    wireSearch(form);
    input.value = 'Claire Wang';
    input.dispatchEvent(new Event('input'));
    const option = (kind: string): HTMLAnchorElement | undefined =>
      [...document.querySelectorAll<HTMLAnchorElement>('.suggestion')].find((link) => link.querySelector('small')?.textContent === kind);
    const publisher = new URL(option('Publisher')?.href ?? '').searchParams;
    expect(Object.fromEntries(publisher)).toEqual({
      publisher: 'Claire Wang',
      scheme: 'custom',
      code: 'topic',
      account: 'domain:lab.example',
      tag: 'existing',
      sort: 'rated',
      range: '7d',
    });
    const tag = new URL(option('Keyword')?.href ?? '').searchParams;
    expect(tag.getAll('tag')).toEqual(['existing', 'claire wang']);
    expect(tag.get('publisher')).toBe('Old name');
    expect(tag.has('q')).toBe(false);
    expect(tag.get('range')).toBe('7d');

    input.value = 'TestLab';
    input.dispatchEvent(new Event('input'));
    expect(option('GitHub')?.querySelector('.suggestion-icon.affiliation-icon--github')).toBeInstanceOf(HTMLSpanElement);
    expect(option('Hugging Face')?.querySelector('.suggestion-icon.affiliation-icon--huggingface')).toBeInstanceOf(HTMLSpanElement);
    expect(Object.fromEntries(new URL(option('Hugging Face')?.href ?? '').searchParams)).toEqual({
      account: 'huggingface:TestLab',
      publisher: 'Old name',
      scheme: 'custom',
      code: 'topic',
      tag: 'existing',
      sort: 'rated',
      range: '7d',
    });

    input.value = 'existing';
    input.dispatchEvent(new Event('input'));
    expect(option('Keyword')).toBeUndefined();
    for (const value of ['two', 'three', 'four', 'five']) {
      const hidden = document.createElement('input');
      hidden.type = 'hidden';
      hidden.name = 'tag';
      hidden.value = value;
      form.append(hidden);
    }
    input.value = 'sixth';
    input.dispatchEvent(new Event('input'));
    expect(option('Keyword')).toBeUndefined();
    expect(option('Publisher')).toBeDefined();
  });

  it('suggests fields and campaign titles and replaces the existing campaign scope', async () => {
    document.body.innerHTML =
      '<form><input id="search" name="q"><input type="hidden" name="campaign" value="biology"><input type="hidden" name="sort" value="rated"><div id="search-suggestions" hidden></div></form>';
    const form = document.querySelector('form');
    if (!form) throw new Error('Missing search form');
    const input = form.querySelector<HTMLInputElement>('#search');
    if (!input) throw new Error('Missing search input');
    const digest = 'a'.repeat(64);
    const lookup = vi.fn(async () =>
      Response.json([
        { scope: 'physics', label: 'Physics' },
        { scope: digest, label: 'Spectral gaps' },
      ]),
    );
    vi.stubGlobal('fetch', lookup);
    try {
      wireSearch(form);
      input.value = 'Physics';
      input.dispatchEvent(new Event('input'));
      expect(form.querySelector('.suggestion-text')?.textContent).toContain('Search for “Physics”');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      const option = () => form.querySelector<HTMLAnchorElement>('[aria-selected="true"]');
      const selected = option()?.href;
      expect(selected).toContain('subject=');
      await vi.advanceTimersByTimeAsync(150);
      expect(lookup).toHaveBeenCalledWith('/api/campaigns/suggestions?q=Physics', expect.anything());
      expect(option()?.href).toBe(selected);
      const scopes = [...form.querySelectorAll<HTMLAnchorElement>('.suggestion')].filter(
        (link) => link.querySelector('small')?.textContent === 'Campaign',
      );
      expect(scopes.map((link) => link.querySelector('.suggestion-label')?.textContent)).toEqual(['Physics', 'Spectral gaps']);
      expect([...form.querySelectorAll('.suggestion small')].map((item) => item.textContent).slice(0, 7)).toEqual([
        'Text search',
        'Campaign',
        'Campaign',
        'Subject · math.MP',
        expect.stringContaining('Subject · '),
        'GitHub',
        'Hugging Face',
      ]);
      expect(scopes.map((link) => Object.fromEntries(new URL(link.href).searchParams))).toEqual([
        { campaign: 'physics', sort: 'rated' },
        { campaign: digest, sort: 'rated' },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not reopen dismissed suggestions when a campaign lookup finishes', async () => {
    document.body.innerHTML = '<form><input id="search" name="q"><div id="search-suggestions" hidden></div></form>';
    const form = document.querySelector('form');
    if (!form) throw new Error('Missing search form');
    const input = form.querySelector<HTMLInputElement>('#search');
    if (!input) throw new Error('Missing search input');
    const suggestions = form.querySelector<HTMLElement>('#search-suggestions');
    if (!suggestions) throw new Error('Missing search suggestions');
    let finishLookup: (response: Response) => void = () => {};
    const lookup = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finishLookup = resolve;
        }),
    );
    vi.stubGlobal('fetch', lookup);
    try {
      wireSearch(form);
      input.value = 'Physics';
      input.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(150);
      expect(lookup).toHaveBeenCalledOnce();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      finishLookup(Response.json([{ scope: 'physics', label: 'Physics' }]));
      await vi.advanceTimersByTimeAsync(1);
      expect(suggestions.hidden).toBe(true);
      expect(suggestions.querySelector('a[href*="campaign=physics"]')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not offer filters whose value exceeds their allowed length', () => {
    expect(searchSuggestions('x'.repeat(65)).some((s) => s.field === 'tag')).toBe(false);
    expect(searchSuggestions('x'.repeat(81)).some((s) => s.field === 'publisher')).toBe(false);
    expect(searchSuggestions('Photon   Transport')).toContainEqual({
      label: 'photon transport',
      kind: 'Keyword',
      field: 'tag',
      value: 'photon transport',
    });
  });
  it('preserves other filters and sort when choosing a subject; supports keyboard dismissal', () => {
    document.body.innerHTML =
      '<form id="filters"><input id="search" name="q"><input type="hidden" name="subject" value="arxiv:cs.AI"><input type="hidden" name="account" value="domain:azaho.org"><input name="sort" value="cited"><input name="range" value="all"><div id="search-suggestions" hidden></div></form>';
    const form = document.querySelector('form');
    if (!form) throw new Error('Missing search form');
    wireSearch(form);
    const input = document.querySelector('input');
    if (!input) throw new Error('Missing search input');
    input.value = 'neuro';
    input.dispatchEvent(new Event('input'));
    const textOption = document.querySelector<HTMLAnchorElement>('#search-option-0');
    if (!textOption) throw new Error('Missing text suggestion');
    expect(textOption.getAttribute('role')).toBe('option');
    expect(Object.fromEntries(new URL(textOption.href).searchParams)).toEqual({
      scheme: 'arxiv',
      code: 'cs.AI',
      account: 'domain:azaho.org',
      q: 'neuro',
    });
    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false); // Unselected Enter remains a normal text-search submission.
    const suggestion = document.querySelector<HTMLAnchorElement>('#search-option-1');
    if (!suggestion) throw new Error('Missing subject suggestion');
    const url = new URL(suggestion.href);
    expect(Object.fromEntries(url.searchParams)).toEqual({ account: 'domain:azaho.org', sort: 'cited', subject: 'arxiv:q-bio.NC' });
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    expect(input.getAttribute('aria-activedescendant')).toBe('search-option-1');
    expect(document.activeElement).toBe(input);
    const firstEscape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(firstEscape);
    expect(firstEscape.defaultPrevented).toBe(true);
    expect(input.value).toBe('neuro');
    expect(document.activeElement).toBe(input);
    expect(document.querySelector<HTMLElement>('#search-suggestions')?.hidden).toBe(true);
    const secondEscape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    input.dispatchEvent(secondEscape);
    expect(secondEscape.defaultPrevented).toBe(false);
  });
});
