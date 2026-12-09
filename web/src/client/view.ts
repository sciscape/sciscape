/** Rendering of a verified publication view. All publisher text goes through textContent or the sanitizer. */
import { APPROVED_LICENSE_SHA256, BASELINE_LICENSE_SHA256, parseCitationTarget, sha256Hex, zipSizeOf } from '@sci/core';
import { type Account, affiliation } from '../shared/affiliations.ts';
import { categoryTopic } from '../shared/categories.ts';
import { citationLink, displayKind, isDigest, publicationPath } from '../shared/ids.ts';
import { button, errorMessage, formatBytes, h, link, saveBytes } from './dom.ts';
import { renderableImage, sizeFigure } from './images.ts';
import { inlineMetadata } from './math.ts';
import type { VerifiedView } from './model.ts';
import type { AssociationResult, CatalogEvidence, RevocationResult, TimestampCheck } from './online.ts';
import { renderMarkdown, renderPlainText } from './render.ts';
import { reportButton } from './reports.ts';
import { showResearchAgents } from './research-agents.ts';
import { localizeTimes } from './time.ts';

const MAX_INLINE_TEXT = 1024 * 1024;

function evidenceAffiliation(account: Account): HTMLElement {
  const { text, href, icon, label } = affiliation(account, true);
  const handle = h('bdi', { text });
  if (!href) return handle;
  return h(
    'a',
    { attrs: { href, rel: 'nofollow', 'aria-label': label ?? text } },
    h('span', { className: `affiliation-icon affiliation-icon--${icon}`, attrs: { 'aria-hidden': 'true' } }),
    handle,
  );
}

function evidenceAffiliations(accounts: Account[]) {
  return accounts.length ? accounts.flatMap((account, i) => [i ? ', ' : '', evidenceAffiliation(account)]) : ['none'];
}

export interface ViewOptions {
  /** `publication`: catalog metadata is already on the page; show verified metadata collapsed. */
  mode: 'reader' | 'publication';
  /** Catalog metadata and citations were rendered by the Worker. */
  catalog?: boolean;
  /** Explicit network action for local input (associations, revocation, timestamps). */
  onOnlineChecks?: () => void;
  heading?: HTMLElement;
  sidebar?: HTMLElement;
}

export class PublicationRenderer {
  readonly root: HTMLElement;
  private readonly verdict: HTMLParagraphElement;
  private readonly checks: HTMLUListElement;
  private readonly completeItem: HTMLLIElement;
  private readonly displayItem: HTMLLIElement;
  private readonly evidence: HTMLDListElement;
  private readonly evidenceSlots = new Map<string, HTMLElement>();
  private readonly objectUrls: string[] = [];
  private displayedOk = true;
  private readonly downloads = new Map<string, Set<HTMLElement>>();
  private readonly unsubscribe?: () => void;
  private disposed = false;
  private readonly linkNotices = new WeakSet<HTMLAnchorElement>();
  readonly paths: ReadonlySet<string>;

  constructor(
    readonly view: VerifiedView,
    private readonly options: ViewOptions,
  ) {
    this.paths = new Set(view.manifest.files.keys());
    this.root = h('div', { className: 'verified-publication' });
    this.verdict = h('p', { className: 'verdict' });
    this.checks = h('ul', { className: 'checks' });
    this.completeItem = h('li');
    this.displayItem = h('li');
    this.evidence = h('dl', { className: 'evidence' });
    this.unsubscribe = view.files?.subscribe((path) => this.updateDownloads(path));
  }

  /** Build the whole view. Display items are fetched and verified before the verdict is shown. */
  async render(): Promise<void> {
    this.root.replaceChildren();
    const sidebar = this.options.sidebar ?? h('aside', { className: 'reader-sidebar' });
    sidebar.replaceChildren();
    const standalone = this.options.mode === 'reader' && !this.options.catalog;
    if (standalone) {
      const heading = this.options.heading ?? h('div', { className: 'publication-heading' });
      this.renderHeading(heading);
      if (!this.options.heading) this.root.append(heading);
    }
    const display = h('section', { className: 'display-items' });
    this.root.append(display, this.readmeSection());
    if (standalone) this.root.append(this.citationsSection());
    const files = this.fileTreeSection();
    sidebar.append(files);
    void showResearchAgents(this.view, files);
    if (this.options.mode === 'reader') sidebar.append(this.verificationSection());
    if (!this.options.sidebar) this.root.append(sidebar);
    await this.renderDisplay(display);
    this.updateVerdict();
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe?.();
    for (const url of this.objectUrls) URL.revokeObjectURL(url);
  }

  private verificationSection(): HTMLElement {
    const v = this.view;
    const section = h('section', { className: 'verification', attrs: { 'aria-label': 'Publication verification' } }, this.verdict);
    const details = h('details', { className: 'reader-verification' }, h('summary', { text: 'Verification details' }), this.checks);
    this.checks.append(
      h('li', { className: 'ok', text: 'Manifest and signature checked against the publication ID (SCI §6.1)' }),
      h('li', { className: 'ok', text: 'sci.json, README.md, and LICENSE verified (SCI §6.2–6.3)' }),
      this.displayItem,
      this.completeItem,
    );
    this.displayItem.textContent = 'Display items: checking…';
    this.setCompleteState(v.complete ? 'done' : 'pending');
    const id = h('p', { className: 'small mono' }, `sha256:${v.id}`);
    details.append(id);
    if (v.source === 'remote' && v.remote) {
      details.append(
        h(
          'p',
          { className: 'small' },
          'Source: ',
          h('span', { className: 'mono', text: v.remote.descriptorUrl }),
          ` (${v.remote.route === 'entry' ? 'individual files' : 'ZIP ranges'})`,
        ),
      );
    } else {
      details.append(h('p', { className: 'small', text: 'Source: local ZIP file (no network requests).' }));
      if (this.options.onOnlineChecks) {
        const run = this.options.onOnlineChecks;
        section.append(
          button(
            'Check online',
            () => {
              details.open = true;
              run();
            },
            'action',
          ),
          h('p', { className: 'small', text: 'Checks identity, revocation, and timestamps with sciscape and the signer’s hosts.' }),
        );
      }
    }
    details.append(this.evidenceSection(), this.licenseSection(), this.filesSection());
    section.append(details);
    return section;
  }

  private setCompleteState(state: 'pending' | 'running' | 'done' | 'failed', detail = ''): void {
    const item = this.completeItem;
    item.replaceChildren();
    item.className = state === 'done' ? 'ok' : state === 'failed' ? 'fail' : '';
    if (state === 'done') item.textContent = 'Complete bundle checked: every listed file, exact inventory (SCI §6.4)';
    else if (state === 'running') item.textContent = 'Complete bundle check (SCI §6.4): running…';
    else if (state === 'failed') item.textContent = `Complete bundle check (SCI §6.4) did not pass: ${detail}`;
    else {
      const size = zipSizeOf(this.view.manifest.bytes.length, this.view.signature.length, this.view.manifest.files);
      item.append(
        `Complete bundle check (SCI §6.4): not yet performed (${formatBytes(size)}). `,
        button('Verify complete bundle', () => void this.verifyComplete(), 'action'),
      );
    }
  }

  async verifyComplete(): Promise<void> {
    const remote = this.view.remote;
    if (!remote || this.view.complete) return;
    this.setCompleteState('running');
    try {
      await remote.verifyComplete();
      this.view.complete = true;
      this.setCompleteState('done');
    } catch (error) {
      this.setCompleteState('failed', errorMessage(error));
      this.completeItem.append(this.zipFallback());
      this.revealVerification();
    }
    this.updateVerdict();
  }

  private updateVerdict(): void {
    if (this.view.complete) {
      this.verdict.textContent = 'Complete bundle verified';
      this.verdict.className = 'verdict ok';
    } else if (this.displayedOk) {
      this.verdict.textContent = 'Displayed files verified';
      this.verdict.className = 'verdict ok';
    } else {
      this.verdict.textContent = 'Some displayed files could not be verified';
      this.verdict.className = 'verdict warn';
      this.revealVerification();
    }
  }

  private revealVerification(): void {
    const details = this.checks.closest('details');
    if (details) details.open = true;
  }

  private renderHeading(heading: HTMLElement): void {
    const m = this.view.metadata;
    const key = this.view.manifest.publicKey.x;
    const signer = link(`Key ${key.slice(0, 12)}…`, `/?key=${encodeURIComponent(key)}`);
    signer.title = key;
    const title = h('h1');
    const abstract = h('p', { className: 'abstract' });
    inlineMetadata(title, m.title);
    inlineMetadata(abstract, m.abstract);
    heading.replaceChildren(
      title,
      h(
        'div',
        { className: 'pub-meta' },
        h('div', { className: 'pub-byline' }, signer, h('span', { className: 'meta-separator', text: '·' }), reportButton(this.view.id)),
      ),
      abstract,
    );
    const topics = h('div', { className: 'publication-topics' });
    if (m.keywords?.length) topics.append(h('span', { className: 'keywords', text: m.keywords.join(' · ') }));
    for (const { scheme, code } of m.categories ?? []) {
      if (topics.childNodes.length) topics.append(' · ');
      const { text, href } = categoryTopic(scheme, code, 'reader');
      topics.append(link(text, href));
    }
    if (topics.childNodes.length) heading.append(topics);
  }

  private async renderDisplay(container: HTMLElement): Promise<void> {
    const items = this.view.metadata.display ?? [];
    if (!items.length) {
      this.displayItem.textContent = 'Display items: none declared';
      this.displayItem.className = 'ok';
      return;
    }
    let verified = 0;
    for (const item of items) {
      const figure = h('figure');
      container.append(figure);
      const caption = item.caption ? h('figcaption', { text: item.caption }) : null;
      const kind = displayKind(item.path);
      if (kind === 'download') {
        figure.append(this.downloadButton(item.path, `Download ${item.path}`), caption ?? '');
        continue;
      }
      try {
        const bytes = await this.view.readFile(item.path);
        verified++;
        if (kind === 'png' || kind === 'jpeg') {
          const type = renderableImage(bytes);
          if (type) {
            const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
            this.objectUrls.push(url);
            const img = h('img', { attrs: { alt: item.caption ?? item.path, decoding: 'async' } });
            sizeFigure(img, bytes);
            img.src = url;
            figure.append(img);
          } else {
            figure.append(
              h('p', { className: 'small', text: `${item.path}: verified, but not rendered (unsupported or oversized image).` }),
              this.downloadButton(item.path, 'Download'),
            );
          }
        } else {
          const text = bytes.length <= MAX_INLINE_TEXT ? decodeText(bytes) : null;
          const box = h('div', { className: 'readme' });
          if (text === null) box.append(this.downloadButton(item.path, `Download ${item.path}`));
          else if (kind === 'markdown')
            renderMarkdown(box, text, {
              base: item.path,
              paths: this.paths,
              onOpenPath: (p, anchor) => void this.open(p, anchor),
              idPrefix: `d${verified}-`,
            });
          else renderPlainText(box, text);
          figure.append(h('p', { className: 'small mono', text: item.path }), box);
        }
        if (caption) figure.append(caption);
      } catch (error) {
        this.displayedOk = false;
        figure.append(
          h('p', { className: 'problem', text: `${item.path}: ${errorMessage(error)}` }),
          this.downloadButton(item.path, 'Download'),
          caption ?? '',
        );
      }
    }
    this.displayItem.textContent = this.displayedOk
      ? `Display items verified before display: ${verified} of ${items.length} fetched (others offered as downloads)`
      : 'Display items: some could not be retrieved or verified';
    this.displayItem.className = this.displayedOk ? 'ok' : 'fail';
  }

  private readmeSection(): HTMLElement {
    const box = h('div', { className: 'readme', attrs: { 'aria-label': 'Publication text' } });
    renderMarkdown(box, this.view.readme, {
      base: 'README.md',
      paths: this.paths,
      onOpenPath: (p, anchor) => void this.open(p, anchor),
      idPrefix: 'readme-',
    });
    return h('section', { className: 'readme-section' }, box);
  }

  /** Bundle links: verified bytes are offered as downloads, never rendered as HTML. */
  async open(path: string, anchor?: HTMLAnchorElement): Promise<void> {
    if (anchor && !this.linkNotices.has(anchor)) {
      const notice = h('div', { className: 'download-notice' }, h('p', { text: path }), this.downloadButton(path, 'Download'));
      (anchor.closest('p, li') ?? anchor).after(notice);
      this.linkNotices.add(anchor);
    }
    if (!this.downloads.has(path)) {
      this.root.append(h('div', { className: 'download-notice' }, h('p', { text: path }), this.downloadButton(path, 'Download')));
    }
    try {
      const bytes = await this.view.readFile(path);
      if (!this.disposed) saveBytes(bytes, path);
    } catch {
      if (!this.disposed) this.updateDownloads(path);
    }
  }

  private downloadButton(path: string, label: string): HTMLElement {
    const node = h('div', { className: 'file-download', attrs: { 'aria-live': 'polite' } });
    node.dataset.label = label;
    const controls = this.downloads.get(path) ?? new Set<HTMLElement>();
    controls.add(node);
    this.downloads.set(path, controls);
    this.updateDownloads(path);
    return node;
  }

  private updateDownloads(path: string): void {
    const state = this.view.files?.state(path) ?? 'verified';
    for (const node of this.downloads.get(path) ?? []) {
      node.replaceChildren();
      if (state === 'failed') {
        if (node.classList.contains('file-tree-download'))
          node.append(h('span', { className: 'file-name', text: node.dataset.label ?? path }));
        node.append(
          this.zipFallback('Couldn’t retrieve only this file from available archives. The file may still be in the full publication ZIP.'),
        );
      } else {
        const action = button(
          state === 'fetching' ? `${node.dataset.label ?? 'File'} · verifying…` : (node.dataset.label ?? 'Download'),
          () => void this.open(path),
          'download',
        );
        action.disabled = state === 'fetching';
        node.append(action);
        if (state === 'verified' && !node.classList.contains('file-tree-download'))
          node.append(h('span', { className: 'small', text: ' · Verified' }));
      }
    }
  }

  private zipFallback(message = ''): HTMLElement {
    const box = h('p', { className: 'zip-fallback small', text: message });
    if (this.view.files) {
      void this.view.files.bundleUrls().then((urls) => {
        if (this.disposed) return;
        for (const [i, url] of urls.entries()) {
          const a = link(urls.length === 1 ? 'Download ZIP from archive' : `Download ZIP from archive ${i + 1}`, url);
          a.target = '_blank';
          box.append(' ', a);
        }
      });
    }
    return box;
  }

  private evidenceSection(): HTMLElement {
    const x = this.view.manifest.publicKey.x;
    this.slot(
      'Signer key (x)',
      h('span', {}, h('span', { className: 'mono', text: x }), ' ', link('catalog entries', `/?key=${encodeURIComponent(x)}`)),
    );
    this.slot(
      'Account associations',
      h('span', { className: 'small', text: this.view.source === 'local' ? 'Not checked (offline).' : 'Checking…' }),
    );
    this.slot(
      'Key revocation',
      h('span', { className: 'small', text: this.view.source === 'local' ? 'Not checked (offline).' : 'Checking…' }),
    );
    this.slot('Timestamps', h('span', { className: 'small', text: this.view.source === 'local' ? 'Not checked (offline).' : 'Checking…' }));
    return h('section', { className: 'evidence-section' }, h('h3', { text: 'Signer and evidence' }), this.evidence);
  }

  private slot(label: string, content: HTMLElement): void {
    let dd = this.evidenceSlots.get(label);
    if (!dd) {
      dd = h('dd');
      this.evidence.append(h('dt', { text: label }), dd);
      this.evidenceSlots.set(label, dd);
    }
    dd.replaceChildren(content);
  }

  setPending(): void {
    for (const label of ['Account associations', 'Key revocation', 'Timestamps'])
      this.slot(label, h('span', { className: 'small', text: 'Checking…' }));
  }

  showAssociations(catalog: CatalogEvidence | null, checks: AssociationResult[], catalogError?: string): void {
    const box = h('div');
    if (catalogError) box.append(h('p', { className: 'small problem', text: `Catalog evidence unavailable: ${catalogError}` }));
    else if (catalog) {
      const checkedAt = catalog.association_checked_at ? ` (last checked ${catalog.association_checked_at})` : '';
      box.append(
        h('p', { className: 'data-label', text: 'Catalog data (sciscape)' }),
        h('p', { className: 'small' }, 'Verified at admission: ', ...evidenceAffiliations(catalog.admission_accounts)),
        h('p', { className: 'small' }, 'Currently verified: ', ...evidenceAffiliations(catalog.current_accounts), checkedAt),
      );
    } else {
      box.append(h('p', { className: 'small', text: 'Not in the sciscape catalog: no admission-time evidence.' }));
    }
    box.append(h('p', { className: 'data-label', text: 'Checked by your browser (SCI §6.6)' }));
    if (!checks.length) box.append(h('p', { className: 'small', text: 'No account to check.' }));
    for (const c of checks) {
      const name = `${c.account.type}:${c.account.id}`;
      if (c.verified && c.name)
        box.append(
          h('p', {}, 'Publisher: ', h('bdi', { className: 'publisher-name', text: c.name }), ' (', evidenceAffiliation(c.account), ')'),
        );
      if (c.verified && c.note) box.append(h('p', { className: 'small', text: c.note }));
      if (c.verified && c.publicationTimestamp) {
        box.append(
          h('p', { className: 'small ok' }, evidenceAffiliation(c.account), ': verified for this publication'),
          h('p', {
            className: 'small',
            text: `Claim remains hosted. The verified publication timestamp (${c.publicationTimestamp}) precedes the claim’s expiry (${c.expires}).`,
          }),
        );
      } else
        box.append(
          c.verified
            ? h('p', { className: 'small ok' }, evidenceAffiliation(c.account), `: verified (claim expires ${c.expires})`)
            : h('p', { className: 'small warn', text: `${name}: not verified — ${c.issue.message} (${c.issue.outcome})` }),
        );
    }
    this.slot('Account associations', box);
  }

  showRevocation(result: RevocationResult, catalog: CatalogEvidence | null): void {
    const box = h('div');
    if (result.status === 'revoked')
      box.append(
        h('p', {
          className: 'warn',
          text: 'Revoked: sciscape serves a verified revocation record for this key (checked in your browser, SCI §6.7).',
        }),
      );
    else if (result.status === 'none_known')
      box.append(h('p', { className: 'small', text: 'No revocation known to sciscape (this does not prove the key was never revoked).' }));
    else box.append(h('p', { className: 'small problem', text: `Revocation lookup failed: ${result.issue.message}` }));
    if (catalog?.revoked) box.append(h('p', { className: 'small', text: 'Catalog data: key marked revoked.' }));
    this.slot('Key revocation', box);
    if (result.status === 'revoked' || catalog?.revoked) this.revealVerification();
  }

  showTimestamps(checks: TimestampCheck[]): void {
    if (this.options.mode === 'publication' || this.options.catalog) this.updatePublicationTime(checks);
    if (this.options.mode === 'publication') return;
    const box = h('div');
    if (!checks.some((c) => c.result || c.issue))
      box.append(h('p', { className: 'small', text: 'No timestamp proof found (this does not prove that none exists).' }));
    for (const c of checks) {
      const where = c.source === 'index' ? 'sciscape' : 'archive sidecar';
      if (c.issue) {
        box.append(h('p', { className: 'small problem', text: `${where}: ${c.issue.message}` }));
        continue;
      }
      if (!c.result) continue;
      for (const proof of c.result.proofs) {
        if (proof.result === 'verified') {
          const tsa = proof.tsa?.name ?? proof.tsa?.subject ?? 'unknown authority';
          const accuracy = proof.accuracySeconds !== undefined ? ` ±${proof.accuracySeconds}s` : '';
          box.append(h('p', { className: 'small ok', text: `${where}: signature existed by ${proof.genTime}${accuracy} — ${tsa}` }));
        } else {
          box.append(
            h('p', { className: 'small warn', text: `${where}: proof ${proof.result}${proof.issue ? ` — ${proof.issue.message}` : ''}` }),
          );
        }
      }
      if (c.result.framing === 'malformed')
        box.append(h('p', { className: 'small warn', text: `${where}: timestamp file is malformed after offset ${c.result.stopOffset}.` }));
    }
    box.append(
      h('p', {
        className: 'small muted',
        text: 'Trust anchors: FreeTSA root CA and Open TSA timestamping CA. TSA certificate revocation is not checked in the browser. A failed timestamp never invalidates the signature.',
      }),
    );
    this.slot('Timestamps', box);
  }

  private updatePublicationTime(checks: TimestampCheck[]): void {
    const slot = this.options.sidebar?.closest('.publication')?.querySelector<HTMLElement>('[data-publication-time]');
    if (!slot) return;
    const proof = checks
      .flatMap((check) => check.result?.proofs ?? [])
      .filter((p) => p.result === 'verified' && p.genTime && Number.isFinite(Date.parse(p.genTime)))
      .sort((a, b) => Date.parse(a.genTime ?? '') - Date.parse(b.genTime ?? ''))[0];
    if (!proof?.genTime) return;
    const detail = `Timestamp verified in your browser: ${proof.genTime}. Trusted authorities: FreeTSA root CA and Open TSA timestamping CA.`;
    const mark = h('span', {
      className: 'timestamp-verified',
      text: '✓',
      attrs: { role: 'img', tabindex: '0', title: detail, 'aria-label': detail },
    });
    slot.replaceChildren(
      h('span', { className: 'meta-separator', text: '·', attrs: { 'aria-hidden': 'true' } }),
      h('span', {}, 'by ', h('time', { attrs: { datetime: proof.genTime } }), mark),
    );
    localizeTimes(slot);
  }

  private licenseSection(): HTMLElement {
    const section = h('section', { className: 'license-section' }, h('h3', { text: 'License' }));
    const text = this.view.license;
    if (text === undefined) {
      section.append(h('p', { className: 'small', text: 'No LICENSE file in this bundle.' }));
      return section;
    }
    const label = h('p', { className: 'small', text: 'LICENSE (verified)' });
    section.append(label);
    const digest = sha256Hex(new TextEncoder().encode(text));
    if (digest === BASELINE_LICENSE_SHA256) label.textContent = 'SCI baseline license 0.1 (verified, exact approved text)';
    else if (APPROVED_LICENSE_SHA256.includes(digest)) label.textContent = 'Approved SCI license (verified, exact approved text)';
    else label.textContent = 'Publisher license (verified; not an approved SCI baseline license)';
    const pre = h('pre', { className: 'license-text', text });
    section.append(h('details', {}, h('summary', { text: 'Show license text' }), pre));
    return section;
  }

  private citationsSection(): HTMLElement {
    const citations = this.view.metadata.citations ?? [];
    const section = h(
      'section',
      { className: 'citations-section' },
      h(
        'div',
        { className: 'section-heading' },
        h('h2', { text: 'References' }),
        h('span', { className: 'muted', text: String(citations.length) }),
      ),
    );
    if (!citations.length) {
      section.append(h('p', { className: 'small', text: 'No citations declared.' }));
      return section;
    }
    const list = h('ol', { className: 'citation-list' });
    for (const c of citations) {
      const parsed = parseCitationTarget(c.target);
      const target = citationLink(c.target, parsed?.kind === 'doi' ? parsed.value : null);
      let node: HTMLElement;
      if (target.kind === 'sci' && isDigest(target.id)) node = link(c.target, publicationPath(target.id));
      else if (target.kind === 'doi' || target.kind === 'url') node = link(c.target, target.href, 'nofollow ugc noopener noreferrer');
      else node = h('span', { text: c.target });
      node.classList.add('target');
      list.append(
        h(
          'li',
          { className: 'citation' },
          c.relations?.length ? h('span', { className: 'relation', text: c.relations.join(', ') }) : null,
          node,
          c.reason ? h('p', { text: c.reason }) : null,
        ),
      );
    }
    section.append(list);
    return section;
  }

  private fileTreeSection(): HTMLElement {
    const list = h('ul', { className: 'file-tree' });
    const folders = new Map<string, HTMLUListElement>([['', list]]);
    const folder = (path: string): HTMLUListElement => {
      const existing = folders.get(path);
      if (existing) return existing;
      const split = path.lastIndexOf('/');
      const parent = folder(split < 0 ? '' : path.slice(0, split));
      const name = path.slice(split + 1);
      const children = h('ul');
      parent.append(
        h(
          'li',
          { className: 'file-folder' },
          h('details', { attrs: path === 'files' ? { open: '' } : {} }, h('summary', { text: `${name}/` }), children),
        ),
      );
      folders.set(path, children);
      return children;
    };
    const entries = [...this.view.manifest.files].sort(
      ([a], [b]) => Number(a.includes('/')) - Number(b.includes('/')) || a.localeCompare(b),
    );
    for (const [path, entry] of entries) {
      const split = path.lastIndexOf('/');
      const action = this.downloadButton(path, path.slice(split + 1));
      action.classList.add('file-tree-download');
      this.updateDownloads(path);
      folder(split < 0 ? '' : path.slice(0, split)).append(
        h('li', { className: 'file-leaf' }, action, h('span', { className: 'file-size', text: formatBytes(entry.bytes) })),
      );
    }
    return h(
      'section',
      { className: 'files-section' },
      h(
        'div',
        { className: 'section-heading' },
        h('h2', { text: 'Files' }),
        h('span', { className: 'muted', text: String(this.view.manifest.files.size) }),
      ),
      list,
    );
  }

  private filesSection(): HTMLElement {
    const table = h(
      'table',
      { className: 'files' },
      h(
        'thead',
        {},
        h('tr', {}, h('th', { text: 'Path' }), h('th', { text: 'Size' }), h('th', { text: 'SHA-256' }), h('th', { text: '' })),
      ),
    );
    const body = h('tbody');
    for (const [path, entry] of this.view.manifest.files) {
      body.append(
        h(
          'tr',
          {},
          h('td', { className: 'mono', text: path }),
          h('td', { text: formatBytes(entry.bytes) }),
          h('td', { className: 'mono hash', text: entry.sha256 }),
          h('td', {}, this.downloadButton(path, 'Download')),
        ),
      );
    }
    table.append(body);
    return h(
      'section',
      { className: 'files-section' },
      h(
        'details',
        {},
        h('summary', { text: `Manifest hashes (${this.view.manifest.files.size})` }),
        h('p', { className: 'small', text: 'Listed in the signed manifest. Downloads are verified against these hashes before saving.' }),
        h('div', { className: 'table-wrap' }, table),
      ),
    );
  }
}

function decodeText(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
