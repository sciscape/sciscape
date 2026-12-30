// @vitest-environment jsdom

import { Blob as NodeBlob } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { failureReason, openRemote, readerFetch } from '../../src/client/model.ts';
import { Reader, readerParams } from '../../src/client/reader.ts';
import { DESCRIPTOR, makeBundle, mockNet, PNG_1X1, SITE } from './bundle.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
// Optional upstream copy: SCI_TEST_VECTORS, or a sciscape/sci checkout beside this repository.
const VECTORS = process.env.SCI_TEST_VECTORS || join(HERE, '..', '..', '..', '..', 'sci', 'protocol', 'test-vectors', '0.1');
const CORPUS = join(VECTORS, 'publication', 'minimal-baseline', 'bundle.zip');
const FIXTURE = join(HERE, '..', 'fixtures', 'minimal-baseline.zip');
const MINIMAL_ID = 'c016f424ed267b2edc1784101e4bd15b9950957b61f83af22efdaafc450f41f9';
const MINIMAL_SHA256 = createHash('sha256').update(readFileSync(FIXTURE)).digest('hex');

function setup(fetchFn: (input: string, init?: RequestInit) => Promise<Response>, mode: 'reader' | 'publication' = 'reader') {
  document.body.innerHTML = '<section id="reader-app"></section>';
  const app = document.getElementById('reader-app') as HTMLElement;
  const reader = new Reader({ app, mode, origin: SITE, fetch: fetchFn });
  return { app, reader };
}

/** jsdom's Blob lacks arrayBuffer(); browsers and Node have it. */
function zipFile(bytes: Uint8Array): Blob {
  return new NodeBlob([bytes]) as unknown as Blob;
}

const globalFetch = vi.fn(async () => {
  throw new Error('global fetch must not be used');
});

beforeEach(() => {
  vi.stubGlobal('fetch', globalFetch);
  globalFetch.mockClear();
  // jsdom lacks object URLs.
  URL.createObjectURL = vi.fn(() => 'blob:test');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.unstubAllGlobals());

describe('local ZIP path', () => {
  it.each([MINIMAL_ID, 'a'.repeat(64)])('offers an explicit download when ZIP range headers are hidden, verifying ID %s', async (id) => {
    vi.stubGlobal('Blob', NodeBlob);
    const url = 'https://archive.test/paper.zip';
    let downloads = 0;
    const { app, reader } = setup(async (input, init) => {
      if (input === DESCRIPTOR) return Response.json({ schema: 'sci-archive/0.1', bundle_url: url });
      if (input === url && new Headers(init?.headers).has('range')) return new Response('partial', { status: 206 });
      if (input === url) {
        downloads++;
        return new Response(readFileSync(FIXTURE));
      }
      throw new Error('Unexpected URL');
    });
    await reader.openOnline(id, [DESCRIPTOR]);
    expect(app.textContent).toContain('does not support reading parts');
    expect(downloads).toBe(0);
    const button = [...app.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Download and open ZIP'));
    expect(button).toBeDefined();
    button?.click();
    await vi.waitFor(() => {
      if (id === MINIMAL_ID) expect(app.querySelector('.reader-output')?.textContent).toContain('Deterministic SCI test publication');
      else expect(app.textContent).toContain('This ZIP did not pass verification');
    });
    expect(downloads).toBe(1);
  });

  it('fixture is a byte-exact copy of the protocol corpus vector', () => {
    if (existsSync(CORPUS)) {
      expect(createHash('sha256').update(readFileSync(CORPUS)).digest('hex')).toBe(MINIMAL_SHA256);
    }
  });

  it('verifies the minimal-baseline corpus bundle completely with zero network requests', async () => {
    const net = vi.fn(async () => {
      throw new Error('network used');
    });
    const { app, reader } = setup(net);
    const file = zipFile(readFileSync(FIXTURE));
    const view = await reader.openLocal(file, MINIMAL_ID);
    expect(view?.id).toBe(MINIMAL_ID);
    expect(view?.complete).toBe(true);
    expect(net).not.toHaveBeenCalled();
    expect(globalFetch).not.toHaveBeenCalled();
    const text = app.textContent ?? '';
    expect(app.querySelector('.verdict')?.textContent).toBe('Complete bundle verified');
    expect(text).toContain('Deterministic SCI test publication');
    expect(text).toContain('Synthetic conformance fixture; no research claim.');
    expect(text).toContain('SCI baseline license 0.1');
    expect(text).toContain('Not checked (offline).');
    expect(app.querySelectorAll('table.files tbody tr')).toHaveLength(3);
  });

  it('verifies a dropped ZIP in the article, with an inline error and retry for a bad file', async () => {
    const net = vi.fn();
    const { app, reader } = setup(net);
    reader.showInputs(null);
    const drop = (file: Blob) => {
      const event = Object.assign(new Event('drop', { cancelable: true }), { dataTransfer: { files: [file] } });
      app.querySelector('.reader-drop')?.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    };
    drop(zipFile(new Uint8Array([0])));
    await vi.waitFor(() => expect(app.querySelector('.reader-status.problem')?.textContent).toContain('did not pass verification'));
    expect(app.querySelector<HTMLElement>('.reader-inputs')?.hidden).toBe(false);
    drop(zipFile(readFileSync(FIXTURE)));
    await vi.waitFor(() => expect(app.querySelector('.file-tree')).not.toBeNull());
    expect(app.querySelector('.reader-open')).toBeNull();
    expect(app.querySelector('.reader-status')?.textContent).toBe('');
    expect(net).not.toHaveBeenCalled();
  });

  it('checks a selected ZIP against the publication from the reader link', async () => {
    const { app, reader } = setup(vi.fn());
    reader.showInputs('f'.repeat(64));
    const picker = app.querySelector<HTMLInputElement>('#local-zip');
    if (!picker) throw new Error('missing ZIP picker');
    Object.defineProperty(picker, 'files', { value: [zipFile(readFileSync(FIXTURE))] });
    picker.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(app.querySelector('.reader-status.problem')?.textContent).toContain('did not pass verification'));
    expect(app.querySelector('.file-tree')).toBeNull();
  });

  it('rejects the bundle under a different expected ID, and tampered bytes', async () => {
    const { app, reader } = setup(vi.fn());
    const bytes = readFileSync(FIXTURE);
    expect(await reader.openLocal(zipFile(bytes), 'f'.repeat(64))).toBeNull();
    expect(app.querySelector('.reader-status')?.className).toContain('problem');
    const tampered = new Uint8Array(bytes);
    const at = tampered.length - 200; // inside sci.json / central directory region
    tampered[at] = (tampered[at] ?? 0) ^ 0x01;
    expect(await reader.openLocal(zipFile(tampered), null)).toBeNull();
    expect(app.querySelector('.verdict')).toBeNull();
  });

  it('renders README links, PNG display items from verified bytes, and offers others as downloads', async () => {
    const bundle = makeBundle({
      readme: '# Result\n\nSee [the data](files/data.csv) and [elsewhere](https://example.org/).\n\n<script>alert(1)</script>',
      sci: {
        title: 'Rendered publication',
        abstract: 'Abstract text.',
        display: [{ path: 'files/fig.png', caption: 'Figure <1>' }, { path: 'files/page.html' }, { path: 'files/notes.md' }],
        citations: [{ target: 'doi:10.1000/xyz', relations: ['uses'] }, { target: `sci:sha256:${'d'.repeat(64)}` }],
      },
      files: {
        'files/fig.png': PNG_1X1,
        'files/page.html': new TextEncoder().encode('<script>alert(1)</script>'),
        'files/notes.md': new TextEncoder().encode('[back](../README.md) [csv](data.csv)'),
        'files/data.csv': new TextEncoder().encode('a,b\n1,2\n'),
      },
    });
    const { app, reader } = setup(vi.fn());
    const view = await reader.openLocal(zipFile(bundle.zip), bundle.id);
    expect(view).not.toBeNull();
    const img = app.querySelector('figure img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('blob:test');
    expect(img.style.getPropertyValue('--figure-width')).toBe('1px');
    expect(img.alt).toBe('Figure <1>');
    expect(app.querySelector('figcaption')?.textContent).toBe('Figure <1>');
    // HTML display item is never rendered, only offered for download.
    expect(app.innerHTML).not.toContain('<script>');
    expect(Array.from(app.querySelectorAll('button.download')).some((b) => b.textContent === 'Download files/page.html')).toBe(true);
    // README bundle link resolves through the manifest; nested Markdown resolves relative to itself.
    const links = Array.from(app.querySelectorAll<HTMLAnchorElement>('a.bundle-link')).map((a) => a.dataset.sciPath);
    expect(links).toEqual(expect.arrayContaining(['files/data.csv', 'README.md']));
    expect(app.querySelector('a.external')?.getAttribute('href')).toBe('https://example.org/');
    // Citations: DOI linked to doi.org, SCI targets to publication pages.
    expect(app.querySelector('a[href="https://doi.org/10.1000/xyz"]')).not.toBeNull();
    expect(app.querySelector(`a[href="/p/${'d'.repeat(64)}"]`)).not.toBeNull();
    expect(app.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(app.textContent).toContain('No LICENSE file in this bundle.');
  });

  it('runs network checks only after the explicit online action', async () => {
    const bundle = makeBundle({ readme: 'Text', sci: { title: 'T', abstract: 'A' } });
    const net = mockNet(bundle);
    const { app, reader } = setup(net.fetch);
    await reader.openLocal(zipFile(bundle.zip), null);
    expect(net.calls).toHaveLength(0);
    const action = Array.from(app.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Check online'));
    expect(action).toBeDefined();
    expect(action?.closest('details')).toBeNull();
    expect(app.querySelector('.verdict')?.closest('details')).toBeNull();
    action?.click();
    expect(app.querySelector('details.reader-verification[open]')).not.toBeNull();
    await vi.waitFor(() => expect(app.textContent).toContain('No timestamp proof found'));
    const urls = net.calls.map((c) => c.url);
    expect(urls).toContain(`${SITE}/.well-known/sci/index.json`);
    expect(urls.some((u) => u.startsWith(`${SITE}/api/keys/${bundle.x}/revocation/`))).toBe(true);
    expect(urls.some((u) => u.startsWith(`${SITE}/api/catalog/publications?`))).toBe(true);
    // No file content is ever sent.
    expect(net.calls.every((c) => c.init?.body === undefined)).toBe(true);
    expect(app.textContent).toContain('No revocation known to sciscape');
    expect(app.textContent).toContain('Verified at admission: domain:lab.example');
    expect(app.textContent).toMatch(/domain:lab\.example: not verified/);
  });
});

describe('online path', () => {
  it.each([
    ['archive.test', 'https://archive.test/.well-known/sci/archive.json'],
    ['https://archive.test/', 'https://archive.test/.well-known/sci/archive.json'],
    ['github.com/lab/research', 'https://raw.githubusercontent.com/lab/research/main/sci/archive.json'],
    ['hf.co/datasets/lab/research', 'https://huggingface.co/datasets/lab/research/resolve/main/sci/archive.json'],
  ])('discovers and verifies an archive from the URL parameter %s', async (input, descriptor) => {
    const bundle = makeBundle({ readme: 'Hello', sci: { title: 'Discovered', abstract: 'A' } });
    const net = mockNet(bundle, {
      [descriptor]: () => Response.json({ schema: 'sci-archive/0.1', entry_url: 'https://archive.test/p/{id}/{+path}' }),
    });
    const { app, reader } = setup(net.fetch);
    const params = readerParams(`?sha=${bundle.id}&archive=${encodeURIComponent(input)}`);
    await reader.openOnline(bundle.id, params.archives);
    expect(net.calls[0]?.url).toBe(descriptor);
    expect(app.querySelector('.verdict')?.textContent).toBe('Displayed files verified');
    expect(net.calls.some((call) => call.url.includes('/sources'))).toBe(false);
  });

  it('reports a missing descriptor and keeps the shorthand editable', async () => {
    const net = vi.fn(async () => new Response(null, { status: 404 }));
    const { app, reader } = setup(net);
    reader.showInputs(MINIMAL_ID);
    const input = app.querySelector<HTMLInputElement>('#online-archive');
    if (!input) throw new Error('missing archive input');
    input.value = 'missing.example';
    expect(input.checkValidity()).toBe(true);
    expect(net).not.toHaveBeenCalled();
    const form = input.closest('form');
    const submit = new Event('submit', { cancelable: true });
    form?.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(false);
    await reader.openOnline(MINIMAL_ID, [input.value]);
    expect(net.mock.calls).toHaveLength(1);
    expect(app.querySelector('.reader-status')?.textContent).toContain('Check the archive URL');
    expect(app.textContent).toContain('https://missing.example/.well-known/sci/archive.json');
    expect(app.querySelector<HTMLInputElement>('#online-archive')?.value).toBe('missing.example');
    expect(app.querySelector('.reader-inputs details')?.hasAttribute('open')).toBe(true);
  });

  it('offers only a concise message and archive ZIP link for a blocked download', async () => {
    const bundle = makeBundle({
      readme: 'See [data](files/data.csv).',
      sci: { title: 'Fallback', abstract: 'A' },
      files: { 'files/data.csv': new TextEncoder().encode('x') },
    });
    const zipUrl = 'https://archive.test/publication.zip';
    const net = mockNet(bundle, {
      [DESCRIPTOR]: () =>
        Response.json({ schema: 'sci-archive/0.1', entry_url: 'https://archive.test/p/{id}/{+path}', bundle_url: zipUrl }),
      [`https://archive.test/p/${bundle.id}/files/data.csv`]: () => new Response(null, { status: 404 }),
      [zipUrl]: () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const alert = vi.spyOn(window, 'alert');
    const { app, reader } = setup(net.fetch);
    await reader.openOnline(bundle.id, [DESCRIPTOR]);
    app.querySelector<HTMLAnchorElement>('a.bundle-link')?.click();
    await vi.waitFor(() => expect(app.querySelector('.download-notice a')?.getAttribute('href')).toBe(zipUrl));
    expect(alert).not.toHaveBeenCalled();
    const fallback = app.querySelector('.download-notice .file-download');
    expect(fallback?.textContent).toBe(
      'Couldn’t retrieve only this file from available archives. The file may still be in the full publication ZIP. Download ZIP from archive',
    );
    expect(fallback?.querySelectorAll('button, details')).toHaveLength(0);
    expect(fallback?.querySelectorAll('a')).toHaveLength(1);
    const before = net.calls.length;
    app.querySelector<HTMLAnchorElement>('a.bundle-link')?.click();
    await vi.waitFor(() => expect(app.querySelector('.download-notice a')?.getAttribute('href')).toBe(zipUrl));
    expect(net.calls).toHaveLength(before);
    alert.mockRestore();
  });

  it('preserves a file-tree filename and ZIP fallback when the individual file cannot be retrieved', async () => {
    const bundle = makeBundle({
      readme: 'Article text',
      sci: { title: 'Fallback', abstract: 'A' },
      files: { 'files/data.csv': new TextEncoder().encode('x') },
    });
    const zipUrl = 'https://archive.test/publication.zip';
    const net = mockNet(bundle, {
      [DESCRIPTOR]: () =>
        Response.json({ schema: 'sci-archive/0.1', entry_url: 'https://archive.test/p/{id}/{+path}', bundle_url: zipUrl }),
      [`https://archive.test/p/${bundle.id}/files/data.csv`]: () => new Response(null, { status: 404 }),
      [zipUrl]: () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const { app, reader } = setup(net.fetch, 'publication');
    await reader.openOnline(bundle.id, [DESCRIPTOR]);
    const file = Array.from(app.querySelectorAll<HTMLButtonElement>('.file-tree button')).find((b) => b.textContent === 'data.csv');
    const row = file?.closest('.file-leaf');
    file?.click();
    await vi.waitFor(() => expect(row?.querySelector('.zip-fallback a')?.getAttribute('href')).toBe(zipUrl));
    expect(row?.querySelector('.file-name')?.textContent).toBe('data.csv');
    expect(row?.querySelector('.zip-fallback')?.textContent).toContain('Couldn’t retrieve only this file');
    expect(row?.querySelector('.file-size')?.textContent).toBe('1 B');
  });

  it('fetches only displayed files until complete verification is requested', async () => {
    const bundle = makeBundle({
      readme: 'Hello',
      sci: { title: 'Online publication', abstract: 'A', display: [{ path: 'files/fig.png' }] },
      files: { 'files/fig.png': PNG_1X1, 'files/data.csv': new TextEncoder().encode('x') },
    });
    const net = mockNet(bundle);
    const { app, reader } = setup(net.fetch);
    await reader.openOnline(bundle.id, [DESCRIPTOR]);
    expect(app.querySelector('.verdict')?.textContent).toBe('Displayed files verified');
    expect(app.querySelector('figure img')).not.toBeNull();
    expect(net.calls.some((c) => c.url.endsWith('/files/data.csv'))).toBe(false);
    Array.from(app.querySelectorAll('button'))
      .find((b) => b.textContent === 'Verify complete bundle')
      ?.click();
    await vi.waitFor(() => expect(app.querySelector('.verdict')?.textContent).toBe('Complete bundle verified'));
    expect(net.calls.some((c) => c.url.endsWith('/files/data.csv'))).toBe(true);
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it('shows "Displayed files verified" but not "Complete bundle verified" when §6.4 fails', async () => {
    const bundle = makeBundle({
      readme: 'Hello',
      sci: { title: 'Partial', abstract: 'A' },
      files: { 'files/data.csv': new TextEncoder().encode('original') },
    });
    const net = mockNet(bundle, {
      [`https://archive.test/p/${bundle.id}/files/data.csv`]: () => new Response('tampered!', { status: 200 }),
    });
    const { app, reader } = setup(net.fetch);
    await reader.openOnline(bundle.id, [DESCRIPTOR]);
    expect(app.querySelector('.verdict')?.textContent).toBe('Displayed files verified');
    expect(app.textContent).not.toContain('Complete bundle verified');
    Array.from(app.querySelectorAll('button'))
      .find((b) => b.textContent === 'Verify complete bundle')
      ?.click();
    await vi.waitFor(() => expect(app.querySelector('.checks .fail')?.textContent).toContain('did not pass'));
    expect(app.querySelector('details.reader-verification[open]')).not.toBeNull();
  });

  it('uses Sciscape lookup without explicit archives', async () => {
    const bundle = makeBundle({ readme: 'Hello', sci: { title: 'Looked up', abstract: 'A' } });
    const net = mockNet(bundle);
    const { app, reader } = setup(net.fetch, 'publication');
    await reader.openOnline(bundle.id, []);
    expect(net.calls[1]?.url).toBe(`${SITE}/api/publications/${bundle.id}/sources`);
    expect(app.querySelector('.verdict')).toBeNull();
    // Publication mode keeps catalog metadata in the header.
    expect(app.querySelector('details.metadata')).toBeNull();
    expect(app.querySelector('.file-tree')).not.toBeNull();
    expect(app.querySelector('.reader-inputs')?.textContent).toBe('');
  });

  it('uses embedded server-rendered descriptors in publication mode without calling /sources', async () => {
    const bundle = makeBundle({ readme: 'Hello', sci: { title: 'Embedded sources', abstract: 'A' } });
    const net = mockNet(bundle);
    const { app, reader } = setup(net.fetch, 'publication');
    app.dataset.sciDescriptors = JSON.stringify([DESCRIPTOR]);
    await reader.openOnline(bundle.id, []);
    expect(net.calls.some((call) => call.url.includes('/sources'))).toBe(false);
    expect(app.querySelector('.file-tree')).not.toBeNull();
  });

  it('CORS/network failure links to the reader; mirror reports carry only id, descriptor, and reason', async () => {
    const bundle = makeBundle({ readme: 'Hello', sci: { title: 'Blocked by CORS', abstract: 'A' } });
    const net = mockNet(bundle, {
      [DESCRIPTOR]: () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const { app, reader } = setup(net.fetch, 'publication');
    await reader.openOnline(bundle.id, []);
    expect(app.querySelector('.reader-status')?.textContent).toContain('local ZIP');
    expect(app.querySelector('#local-zip')).toBeNull();
    expect(app.querySelector(`a[href="/reader?sha=${bundle.id}"]`)).not.toBeNull();
    const report = Array.from(app.querySelectorAll('button')).find((b) => b.textContent === 'Report this mirror');
    expect(report).toBeDefined();
    report?.click();
    await vi.waitFor(() => expect(app.textContent).toContain('Reported. Thank you.'));
    const call = net.calls.find((c) => c.url === `${SITE}/api/submit/report`);
    expect(call?.init?.method).toBe('POST');
    expect(JSON.parse(String(call?.init?.body))).toEqual({
      id: bundle.id,
      kind: 'mirror_failure',
      descriptor: DESCRIPTOR,
      reason: 'fetch_failed',
    });
  });

  it('explicit archives are not reportable as registered mirrors', async () => {
    const bundle = makeBundle({ readme: 'Hello', sci: { title: 'x', abstract: 'A' } });
    const net = mockNet(bundle, { [DESCRIPTOR]: () => new Response('nope', { status: 404 }) });
    const { app, reader } = setup(net.fetch);
    await reader.openOnline(bundle.id, [DESCRIPTOR]);
    expect(app.querySelector('.source-failures')).not.toBeNull();
    expect(Array.from(app.querySelectorAll('button')).some((b) => b.textContent === 'Report this mirror')).toBe(false);
  });

  it('classifies failures and skips sources serving another publication', async () => {
    const bundle = makeBundle({ readme: 'Hello', sci: { title: 'x', abstract: 'A' } });
    const net = mockNet(bundle);
    const outcome = await openRemote([DESCRIPTOR], 'e'.repeat(64), net.fetch);
    expect(outcome.kind).toBe('failed');
    expect(failureReason({ code: 'transport.fetch_failed', outcome: 'incomplete', requirement: '§6', message: '' })).toBe('fetch_failed');
    expect(failureReason({ code: 'manifest.schema', outcome: 'invalid', requirement: '§3', message: '' })).toBe('invalid_content');
  });

  it('reader fetch policy: HTTPS or same origin only, no credentials, no referrer', async () => {
    const base = vi.fn(async () => new Response('ok'));
    const f = readerFetch(base, SITE);
    await expect(f('http://insecure.example/x')).rejects.toThrow(TypeError);
    await f('https://host.example/x');
    expect(base).toHaveBeenCalledWith(
      'https://host.example/x',
      expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer', mode: 'cors' }),
    );
  });
});
