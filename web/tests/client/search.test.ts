// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { searchSuggestions, wireSearch } from '../../src/client/search.ts';

describe('search suggestions', () => {
  it('offers explicit text, subject, and domain interpretations for ambiguous input', () => {
    expect(searchSuggestions('neuro')).toContainEqual({
      label: 'Neurons and Cognition',
      kind: 'Subject · q-bio.NC',
      field: 'subject',
      value: 'arxiv:q-bio.NC',
    });
    expect(searchSuggestions('cs.AI').map((s) => s.field)).toEqual(['q', 'subject', 'domain']);
    expect(
      searchSuggestions('machine learning')
        .filter((s) => s.field === 'subject')
        .map((s) => s.value),
    ).toEqual(['arxiv:cs.LG', 'arxiv:stat.ML']);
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
  it('recognizes domains and canonical signer keys but leaves ordinary text alone', () => {
    expect(searchSuggestions('AZAHO.ORG')[1]).toMatchObject({ field: 'domain', value: 'azaho.org' });
    const key = 'wQDucupjyU0oPIM6Wc6oyYOayDfL98k7mxs_86n-LSM';
    expect(searchSuggestions(key)[1]).toMatchObject({ field: 'key', value: key });
    expect(searchSuggestions('some arbitrary publication title')).toEqual([
      {
        label: 'Search for “some arbitrary publication title”',
        kind: 'Text search',
        field: 'q',
        value: 'some arbitrary publication title',
      },
    ]);
    expect(searchSuggestions('')).toEqual([]);
  });
  it('preserves other filters and sort when choosing a subject; supports keyboard dismissal', () => {
    document.body.innerHTML =
      '<form id="filters"><input id="search" name="q"><input type="hidden" name="subject" value="arxiv:cs.AI"><input type="hidden" name="domain" value="azaho.org"><input name="sort" value="cited"><div id="search-suggestions" hidden></div></form>';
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
      subject: 'arxiv:cs.AI',
      domain: 'azaho.org',
      sort: 'cited',
      q: 'neuro',
    });
    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false); // Unselected Enter remains a normal text-search submission.
    const suggestion = document.querySelector<HTMLAnchorElement>('#search-option-1');
    if (!suggestion) throw new Error('Missing subject suggestion');
    const url = new URL(suggestion.href);
    expect(Object.fromEntries(url.searchParams)).toEqual({ domain: 'azaho.org', sort: 'cited', subject: 'arxiv:q-bio.NC' });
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
