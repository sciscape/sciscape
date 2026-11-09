/** Small content-report form shared by catalog rows and both readers. */
import type { FetchLike } from '@sci/core';
import { DIGEST_RE } from '../shared/ids.ts';
import { button, h } from './dom.ts';
import { loadIndex } from './online.ts';

/** Reporting is an index extension, discovered from the platform serving this UI. */
async function reportEndpoint(fetchFn: FetchLike): Promise<string> {
  try {
    const index = await loadIndex(
      (url, init) => fetchFn(url, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' }),
      location.origin,
    );
    const endpoint = index.fields.get('report_url');
    if (typeof endpoint !== 'string') throw new Error('Missing report_url');
    const url = new URL(endpoint);
    const localHttp = url.protocol === 'http:' && url.origin === location.origin;
    if ((url.protocol !== 'https:' && !localHttp) || url.username || url.password || url.hash) {
      throw new Error('Invalid report_url');
    }
    return url.href;
  } catch {
    throw new Error('Reporting is unavailable: couldn’t load the platform’s report endpoint. Please try again later.');
  }
}

export function openReport(id: string, fetchFn: FetchLike = (url, init) => fetch(url, init)): void {
  if (!DIGEST_RE.test(id) || document.querySelector('.report-dialog')) return;
  const opener = document.activeElement as HTMLElement | null;
  const dialog = h('dialog', { className: 'report-dialog', attrs: { 'aria-labelledby': 'report-heading' } });
  const heading = h('h2', { text: 'Report publication', attrs: { id: 'report-heading' } });
  const publication = h('input', { attrs: { id: 'report-publication', type: 'text', readonly: '', value: id } });
  const reason = h('textarea', {
    attrs: {
      id: 'report-reason',
      rows: '5',
      maxlength: '2000',
      required: '',
      placeholder: 'Describe the issue. Include a file name if relevant.',
    },
  });
  const status = h('p', { className: 'report-status', attrs: { role: 'status' } });
  const submit = h('button', { className: 'report-submit', text: 'Submit report', attrs: { type: 'submit' } });
  const form = h(
    'form',
    {},
    h('label', { text: 'Publication ID', attrs: { for: 'report-publication' } }),
    publication,
    h('label', { text: 'Reason', attrs: { for: 'report-reason' } }),
    reason,
    status,
    h(
      'div',
      { className: 'report-actions' },
      button('Cancel', () => dialog.close()),
      submit,
    ),
  );
  let sending = false;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (sending) return;
    const explanation = reason.value.trim();
    if (!explanation || [...explanation].length > 2000) {
      status.textContent = 'Please enter a reason of up to 2,000 characters.';
      reason.focus();
      return;
    }
    sending = true;
    submit.disabled = true;
    submit.textContent = 'Submitting…';
    status.textContent = '';
    try {
      const endpoint = await reportEndpoint(fetchFn);
      const response = await fetchFn(endpoint, {
        method: 'POST',
        credentials: 'omit',
        mode: 'cors',
        referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, kind: 'content', reason: explanation }),
      });
      if (!response.ok) {
        if (response.status === 429) throw new Error('Too many reports. Please wait a moment and try again.');
        if (response.status === 404)
          throw new Error('This publication is not registered with Sciscape, so it cannot be reported here yet.');
        throw new Error('Couldn’t submit your report. Please try again.');
      }
      const data: unknown = await response.json();
      if (!data || typeof data !== 'object' || !('report_id' in data) || typeof data.report_id !== 'string') {
        throw new Error('Couldn’t confirm your report was received. Please try again.');
      }
      if (!dialog.isConnected) return;
      heading.textContent = 'Report received';
      const local = 'preview' in data && data.preview === true;
      const close = button('Done', () => dialog.close(), 'report-submit');
      form.replaceChildren(
        h('p', {
          text: local
            ? 'Local preview: your report was saved on this computer only.'
            : 'Thanks. Your report has been submitted for review.',
        }),
        h('p', { className: 'small report-reference', text: `Reference: ${data.report_id}` }),
        h('div', { className: 'report-actions' }, close),
      );
      close.focus();
    } catch (error) {
      status.textContent =
        error instanceof Error && !(error instanceof TypeError) ? error.message : 'Couldn’t submit your report. Please try again.';
    } finally {
      sending = false;
      submit.disabled = false;
      submit.textContent = 'Submit report';
    }
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    opener?.focus();
  });
  dialog.append(heading, form);
  document.body.append(dialog);
  dialog.showModal();
  reason.focus();
}

export function reportButton(id: string): HTMLButtonElement {
  return button('Report', () => openReport(id), 'report-link');
}

export function wireReportButtons(root: ParentNode): void {
  for (const action of root.querySelectorAll<HTMLButtonElement>('[data-report-id]:not([data-report-ready])')) {
    action.dataset.reportReady = '1';
    action.addEventListener('click', () => openReport(action.dataset.reportId ?? ''));
  }
}
