// @vitest-environment jsdom
import type { FetchLike } from '@sci/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openReport, wireReportButtons } from '../../src/client/reports.ts';

const id = 'a'.repeat(64);
const endpoint = 'https://reports.example.org/content';
const descriptor = (report_url: unknown = endpoint) =>
  Response.json({
    schema: 'sci-index/0.1',
    publication_lookup_url: 'https://example.org/publications/{id}/sources',
    revocation_lookup_url: 'https://example.org/keys/{x}/{file}',
    timestamp_lookup_url: 'https://example.org/publications/{id}/timestamps',
    report_url,
  });
beforeEach(() => {
  document.body.replaceChildren();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(() => vi.unstubAllGlobals());
const submit = () => document.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

describe('content report dialog', () => {
  it('prefills the immutable publication ID and submits only the supported content-report fields', async () => {
    const fetch = vi.fn<FetchLike>(async (_url, init) =>
      init?.method === 'POST' ? Response.json({ report_id: 'case-123' }, { status: 202 }) : descriptor(),
    );
    openReport(id, fetch);
    expect((document.querySelector('#report-publication') as HTMLInputElement).value).toBe(id);
    expect((document.querySelector('#report-publication') as HTMLInputElement).readOnly).toBe(true);
    (document.querySelector('#report-reason') as HTMLTextAreaElement).value = '  Problem in files/data.csv  ';
    submit();
    submit();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Report received'));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]?.[0]).toBe(`${location.origin}/.well-known/sci/index.json`);
    expect(fetch.mock.calls[1]?.[0]).toBe(endpoint);
    const init = fetch.mock.calls[1]?.[1] as RequestInit | undefined;
    expect(init?.credentials).toBe('omit');
    expect(init?.mode).toBe('cors');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ id, kind: 'content', reason: 'Problem in files/data.csv' });
    expect(document.body.textContent).toContain('case-123');
  });

  it('does not submit an empty reason', () => {
    const fetch = vi.fn();
    openReport(id, fetch);
    submit();
    expect(fetch).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Please enter a reason');
  });

  for (const [code, message] of [
    [429, 'Too many reports'],
    [404, 'not registered'],
    [503, 'Couldn’t submit'],
  ] as const) {
    it(`keeps the reason and permits retry after HTTP ${code}`, async () => {
      openReport(id, async (_url, init) => (init?.method === 'POST' ? new Response(null, { status: code }) : descriptor()));
      (document.querySelector('#report-reason') as HTMLTextAreaElement).value = 'My reason';
      submit();
      await vi.waitFor(() => expect(document.querySelector('[role=status]')?.textContent).toContain(message));
      expect((document.querySelector('#report-reason') as HTMLTextAreaElement).value).toBe('My reason');
      expect((document.querySelector('[type=submit]') as HTMLButtonElement).disabled).toBe(false);
    });
  }

  for (const reportUrl of [null, 'javascript:alert(1)', 'http://external.example/report', 'https://user:pass@example.org/report']) {
    it(`does not send the report to an invalid advertised endpoint: ${reportUrl}`, async () => {
      const fetch = vi.fn<FetchLike>(async () => descriptor(reportUrl));
      openReport(id, fetch);
      (document.querySelector('#report-reason') as HTMLTextAreaElement).value = 'My reason';
      submit();
      await vi.waitFor(() => expect(document.querySelector('[role=status]')?.textContent).toContain('Reporting is unavailable'));
      expect(fetch).toHaveBeenCalledTimes(1);
      expect((document.querySelector('#report-reason') as HTMLTextAreaElement).value).toBe('My reason');
    });
  }

  it('supports a same-origin HTTP endpoint for local development', async () => {
    const local = `${location.origin}/local-reports`;
    const fetch = vi.fn<FetchLike>(async (_url, init) =>
      init?.method === 'POST' ? Response.json({ report_id: 'local-test' }, { status: 202 }) : descriptor(local),
    );
    openReport(id, fetch);
    (document.querySelector('#report-reason') as HTMLTextAreaElement).value = 'Local test';
    submit();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Report received'));
    expect(fetch.mock.calls[1]?.[0]).toBe(local);
  });

  it('wires appended catalog actions, opens one dialog, and restores focus when closed', () => {
    document.body.innerHTML = `<button data-report-id="${id}">Report</button>`;
    wireReportButtons(document);
    wireReportButtons(document);
    const action = document.querySelector('button') as HTMLButtonElement;
    action.focus();
    action.click();
    action.click();
    expect(document.querySelectorAll('dialog')).toHaveLength(1);
    (document.querySelector('dialog') as HTMLDialogElement).close();
    expect(document.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(action);
  });
});
