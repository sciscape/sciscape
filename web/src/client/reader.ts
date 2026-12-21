/**
 * Browser reader (`/reader` and the reader section of `/p/{id}`).
 *
 * Online: resolve sources (Sciscape lookup, or explicit `archive` descriptors), fetch files
 * directly from external hosts, verify (§6.1–6.3) before display, and run identity,
 * revocation, and timestamp checks. Local ZIP: complete verification with no network request
 * unless the user explicitly asks for online checks.
 */
import type { Account, FetchLike, IndexDescriptor } from '@sci/core';
import { DIGEST_RE, MAX_READER_ARCHIVES, resolveArchiveInput } from '../shared/ids.ts';
import { liftCampaignSummary } from './campaign-summary.ts';
import { shortenPublicationUrl, wireCopyLinks } from './copy-link.ts';
import { button, errorMessage, h, link } from './dom.ts';
import { inlineMetadata } from './math.ts';
import { openRemote, readerFetch, remoteView, type SourceFailure, type VerifiedView, verifyLocalZip } from './model.ts';
import {
  type AssociationResult,
  type CatalogEvidence,
  checkAssociation,
  checkRevocation,
  indexTimestamps,
  loadCatalogEvidence,
  loadIndex,
  lookupSources,
  type TimestampCheck,
  verifyTimestamps,
} from './online.ts';
import { readerInputs } from './reader-inputs.ts';
import { wireReportButtons } from './reports.ts';
import { localizeTimes } from './time.ts';
import { PublicationRenderer } from './view.ts';
import { downloadZip } from './zip-download.ts';

export interface ReaderContext {
  app: HTMLElement;
  mode: 'reader' | 'publication';
  origin: string;
  fetch: FetchLike;
}

const REASON_TEXT: Record<SourceFailure['reason'], string> = {
  fetch_failed: 'could not be fetched (network error or the host does not allow browser access via CORS)',
  not_found: 'returned 404',
  http_error: 'returned an HTTP error',
  invalid_content: 'served content that failed verification',
  unsupported: 'uses an unsupported schema',
  incomplete: 'could not be checked',
};

function parseEmbeddedDescriptors(raw: string | undefined): string[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const urls = parsed.filter((d): d is string => typeof d === 'string' && /^https:\/\/[^/?#@\s]+(\/[^\s]*)?$/.test(d));
    return urls.length > 0 ? urls : null;
  } catch {
    return null;
  }
}

export class Reader {
  private readonly status: HTMLParagraphElement;
  private readonly output: HTMLDivElement;
  private readonly inputs: HTMLElement;
  private readonly details: HTMLElement;
  private readonly feedback: HTMLElement;
  private readonly heading: HTMLElement | null;
  private renderer: PublicationRenderer | null = null;
  private index: IndexDescriptor | null = null;

  constructor(private readonly ctx: ReaderContext) {
    this.status =
      ctx.app.querySelector<HTMLParagraphElement>('[data-reader-error]') ??
      h('p', { className: 'reader-status', attrs: { role: 'status' } });
    this.output = h('div', { className: 'reader-output' });
    this.inputs = h('section', { className: 'reader-inputs' });
    this.details = h('div', { className: 'reader-details' });
    this.feedback = h('div', { className: 'reader-feedback' });
    const page = ctx.app.closest('.publication');
    this.heading = page?.querySelector<HTMLElement>('[data-reader-heading]') ?? null;
    const sidebar = page?.querySelector<HTMLElement>('[data-reader-sidebar]') ?? ctx.app;
    if (ctx.mode === 'reader') {
      ctx.app.append(this.status, this.inputs, this.feedback, this.output);
      sidebar.append(this.details);
    } else if (ctx.app.hasAttribute('data-campaign')) {
      ctx.app.append(this.status, this.inputs, this.feedback, this.output);
      sidebar.append(this.details);
    } else {
      ctx.app.append(this.output);
      sidebar.append(this.status, this.feedback, this.details, this.inputs);
    }
  }

  setStatus(text: string, kind: '' | 'problem' | 'ok' = ''): void {
    this.status.textContent = text;
    this.status.className = `reader-status ${kind}`.trim();
  }

  /** Local ZIP input and the online form. */
  showInputs(expectedId: string | null, archiveInput = ''): void {
    this.inputs.replaceChildren();
    if (this.ctx.mode === 'publication') {
      if (this.status.classList.contains('problem') && expectedId) this.inputs.append(link('Open in reader', `/reader?sha=${expectedId}`));
      return;
    }
    this.inputs.hidden = false;
    this.inputs.append(
      readerInputs(
        expectedId ?? '',
        archiveInput,
        (file, id) => void this.openLocal(file, id),
        (message) => this.setStatus(message, 'problem'),
      ),
    );
  }

  private showPublication(view: VerifiedView): void {
    const page = this.ctx.app.closest<HTMLElement>('.publication');
    if (page) page.dataset.sciId = view.id;
    const sidebar = page?.querySelector<HTMLElement>('.reader-sidebar');
    if (sidebar) sidebar.hidden = false;
    if (page && this.ctx.app.hasAttribute('data-campaign')) liftCampaignSummary(page);
    if (this.ctx.mode === 'reader') {
      document.title = `${view.metadata.title} · sciscape`;
      this.inputs.replaceChildren();
    }
  }

  async openLocal(file: Blob, expectedId: string | null): Promise<VerifiedView | null> {
    this.renderer?.dispose();
    this.output.replaceChildren();
    this.details.replaceChildren();
    this.feedback.replaceChildren();

    if (expectedId !== null && !DIGEST_RE.test(expectedId)) {
      this.setStatus('The expected ID must be 64 lowercase hexadecimal characters.', 'problem');
      return null;
    }
    this.inputs.hidden = true;
    this.setStatus('Verifying local ZIP…');
    let view: VerifiedView;
    try {
      view = await verifyLocalZip(file, expectedId ?? undefined);
    } catch (error) {
      this.inputs.hidden = false;
      this.setStatus(`This ZIP did not pass verification: ${errorMessage(error)}`, 'problem');
      return null;
    }
    const renderer = new PublicationRenderer(view, {
      mode: this.ctx.mode,
      sidebar: this.details,
      catalog: Boolean(this.ctx.app.dataset.sciId),
      ...(this.heading ? { heading: this.heading } : {}),
      onOnlineChecks: () => void this.onlineChecks(renderer),
    });
    this.renderer = renderer;
    this.output.append(renderer.root);
    await renderer.render();
    this.setStatus('');
    this.showPublication(view);
    return view;
  }

  private async getIndex(): Promise<IndexDescriptor> {
    this.index ??= await loadIndex(this.ctx.fetch, this.ctx.origin);
    return this.index;
  }

  async openOnline(id: string, archives: readonly string[]): Promise<void> {
    this.renderer?.dispose();
    this.output.replaceChildren();
    this.details.replaceChildren();
    this.feedback.replaceChildren();

    const explicit = archives.length > 0;
    const embeddedDescriptors =
      !explicit && this.ctx.mode === 'publication' ? parseEmbeddedDescriptors(this.ctx.app.dataset.sciDescriptors) : null;
    let descriptors: readonly string[];
    this.setStatus(explicit || embeddedDescriptors ? 'Fetching from the archive…' : 'Looking up sources…');
    try {
      descriptors = explicit
        ? archives.map((input) => {
            const descriptor = resolveArchiveInput(input);
            if (descriptor === null) throw new Error('Enter an archive domain, repository, or HTTPS descriptor URL.');
            return descriptor;
          })
        : (embeddedDescriptors ?? (await lookupSources(await this.getIndex(), id, this.ctx.fetch)));
    } catch (error) {
      this.setStatus(`Source lookup failed: ${errorMessage(error)}`, 'problem');
      this.showInputs(id, archives[0] ?? '');
      return;
    }
    if (!descriptors.length) {
      this.setStatus('No known sources for this publication. Supply an archive descriptor or a local ZIP.', 'problem');
      this.showInputs(id, archives[0] ?? '');
      return;
    }
    this.setStatus(`Fetching and verifying files from ${descriptors.length === 1 ? 'the source' : `${descriptors.length} sources`}…`);
    const outcome = await openRemote(descriptors, id, this.ctx.fetch);
    if (outcome.failures.length) this.feedback.append(this.failurePanel(id, outcome.failures, !explicit));
    if (outcome.kind === 'definitive') {
      this.setStatus(`Publication failed verification (${outcome.issue.outcome}): ${outcome.issue.message}`, 'problem');
      this.showInputs(id, archives[0] ?? '');
      return;
    }
    if (outcome.kind === 'failed') {
      const cors = outcome.failures.some((f) => f.reason === 'fetch_failed');
      this.setStatus(
        outcome.bundleUrls.length
          ? 'This archive does not support reading parts of its ZIP in the browser. Download and open the complete ZIP below.'
          : cors
            ? 'Could not retrieve the publication in the browser. The host may not allow cross-origin access; open it in the reader using a local ZIP.'
            : explicit
              ? 'Could not read from the supplied archive. Check the archive URL: its descriptor may be missing or invalid, or it may not contain this publication.'
              : 'No source provided a verifiable copy of this publication.',
        'problem',
      );
      this.showInputs(id, archives[0] ?? '');
      for (const url of outcome.bundleUrls) {
        const download = button('Download and open ZIP (up to 32 MB)', async () => {
          download.disabled = true;
          this.setStatus('Downloading ZIP…');
          try {
            await this.openLocal(await downloadZip(url, this.ctx.fetch), id);
          } catch (error) {
            this.setStatus(`ZIP download failed: ${errorMessage(error)}`, 'problem');
          } finally {
            download.disabled = false;
          }
        });
        this.feedback.append(h('p', {}, download, ' · ', link('Download ZIP directly', url)));
      }
      return;
    }
    let view: VerifiedView;
    try {
      view = await remoteView(outcome.publication, outcome.files);
    } catch (error) {
      this.setStatus(`Publication metadata failed verification: ${errorMessage(error)}`, 'problem');
      this.showInputs(id, archives[0] ?? '');
      return;
    }
    const renderer = new PublicationRenderer(view, {
      mode: this.ctx.mode,
      sidebar: this.details,
      catalog: Boolean(this.ctx.app.dataset.sciId),
      ...(this.heading ? { heading: this.heading } : {}),
    });
    this.renderer = renderer;
    this.output.append(renderer.root);
    this.setStatus('Verifying displayed files…');
    const rendering = renderer.render();
    void this.onlineChecks(renderer);
    await rendering;
    this.setStatus('');
    this.showPublication(view);
  }

  private failurePanel(id: string, failures: SourceFailure[], reportable: boolean): HTMLElement {
    const list = h('ul');
    for (const f of failures) {
      const item = h('li', {}, h('span', { className: 'mono small', text: f.descriptor }), ` ${REASON_TEXT[f.reason]}. `);
      if (reportable) {
        const report = button('Report this mirror', () => {
          report.disabled = true;
          void this.reportMirror(id, f).then((text) => {
            report.replaceWith(h('span', { className: 'small', text }));
          });
        });
        item.append(report);
      }
      list.append(item);
    }
    return h(
      'section',
      { className: 'source-failures' },
      h('h3', { text: 'Sources that failed in this browser' }),
      list,
      reportable
        ? h('p', {
            className: 'small',
            text: 'A report sends only the publication ID, the descriptor URL, and a reason code — never file contents or your browsing history.',
          })
        : null,
    );
  }

  /** Mirror-failure report: ID, registered descriptor, reason code. Nothing else. */
  async reportMirror(id: string, failure: SourceFailure): Promise<string> {
    try {
      const response = await this.ctx.fetch(`${this.ctx.origin}/api/submit/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, kind: 'mirror_failure', descriptor: failure.descriptor, reason: failure.reason }),
      });
      if (response.status === 202) return 'Reported. Thank you.';
      if (response.status === 429) return 'Too many reports; try again later.';
      return `Report not accepted (HTTP ${response.status}).`;
    } catch {
      return 'Report could not be sent.';
    }
  }

  /** Associations, revocation, timestamps. Called automatically online; on request for local input. */
  async onlineChecks(renderer: PublicationRenderer): Promise<void> {
    const view = renderer.view;
    const x = view.manifest.publicKey.x;
    const timestampsOnly = this.ctx.mode === 'publication';
    if (!timestampsOnly) renderer.setPending();
    let index: IndexDescriptor;
    try {
      index = await this.getIndex();
    } catch (error) {
      const issue = { code: 'index.unavailable', outcome: 'incomplete' as const, requirement: '§8.1', message: errorMessage(error) };
      if (!timestampsOnly) {
        renderer.showRevocation({ status: 'error', issue }, null);
        renderer.showAssociations(null, [], errorMessage(error));
      }
      renderer.showTimestamps([{ source: 'index', result: null, issue }]);
      return;
    }
    // Publication bylines use catalog identity evidence; do not fetch publisher claims
    // or run checks whose results are only presented in the standalone reader.
    if (timestampsOnly) {
      renderer.showTimestamps(await this.timestampChecks(view, index));
      return;
    }
    const revocationP = checkRevocation(index, x, this.ctx.fetch);
    const timestampsP = this.timestampChecks(view, index);
    let catalog: CatalogEvidence | null = null;
    let catalogError: string | undefined;
    try {
      catalog = await loadCatalogEvidence(this.ctx.fetch, this.ctx.origin, view.id);
    } catch (error) {
      catalogError = errorMessage(error);
    }
    const revocation = await revocationP;
    renderer.showRevocation(revocation, catalog);
    const timestamps = await timestampsP;
    renderer.showTimestamps(timestamps);
    const accounts = new Map<string, Account>();
    for (const a of [...(catalog?.admission_accounts ?? []), ...(catalog?.current_accounts ?? [])])
      accounts.set(`${a.type}\u0000${a.id}`, a);
    const checks: AssociationResult[] = await Promise.all(
      [...accounts.values()].map((a) => checkAssociation(a, x, this.ctx.fetch, revocation, timestamps)),
    );
    renderer.showAssociations(catalog, checks, catalogError);
  }

  private async timestampChecks(view: VerifiedView, index: IndexDescriptor): Promise<TimestampCheck[]> {
    const out: TimestampCheck[] = [];
    const sources: [TimestampCheck['source'], () => Promise<Uint8Array | null>][] = [
      ['index', () => indexTimestamps(index, view.id, this.ctx.fetch)],
    ];
    const remote = view.remote;
    if (remote) sources.push(['archive', () => remote.fetchTimestampSidecar()]);
    for (const [source, get] of sources) {
      try {
        const file = await get();
        out.push({ source, result: file ? await verifyTimestamps(view.manifest.bytes, view.signature, file, view.id) : null });
      } catch (error) {
        out.push({
          source,
          result: null,
          issue: { code: 'timestamp.unavailable', outcome: 'incomplete', requirement: '§6.8', message: errorMessage(error) },
        });
      }
    }
    return out;
  }
}

/** Parse `/reader` parameters in the browser (the server already rejected malformed ones). */
export function readerParams(search: string): { sha: string | null; archives: string[] } {
  const params = new URLSearchParams(search);
  const sha = params.get('sha');
  const archives = params
    .getAll('archive')
    .filter((a) => resolveArchiveInput(a) !== null)
    .slice(0, MAX_READER_ARCHIVES);
  return { sha: sha && DIGEST_RE.test(sha) ? sha : null, archives };
}

export function startReader(): void {
  localizeTimes(document);
  wireReportButtons(document);
  wireCopyLinks(document);
  const app = document.getElementById('reader-app');
  if (!app) return;
  const mode = app.dataset.sciMode === 'publication' ? 'publication' : 'reader';
  const reader = new Reader({ app, mode, origin: location.origin, fetch: readerFetch() });
  if (app.dataset.sciId) {
    for (const node of document.querySelectorAll<HTMLElement>('.publication-heading h1, .publication-heading .abstract')) {
      inlineMetadata(node, node.textContent ?? '');
    }
  }
  if (mode === 'publication') {
    const id = app.dataset.sciId ?? '';
    if (DIGEST_RE.test(id)) {
      void shortenPublicationUrl(id);
      void reader.openOnline(id, []);
    }
    return;
  }
  const { sha, archives } = readerParams(location.search);
  if (sha && !app.querySelector('[data-reader-error]')) void reader.openOnline(sha, archives);
  else {
    const params = new URLSearchParams(location.search);
    reader.showInputs(params.get('sha'), params.get('archive') ?? '');
  }
}

if (typeof document !== 'undefined' && document.getElementById('reader-app')) startReader();
