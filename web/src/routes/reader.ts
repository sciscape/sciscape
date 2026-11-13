/** `GET /reader`: the browser reader shell (no publication metadata in its HTML). */
import type { Config, Deps } from '../env.ts';
import { BRAND, html } from '../html/html.ts';
import { messagePage, page } from '../html/layout.ts';
import { htmlResponse } from '../http.ts';
import { DIGEST_RE, MAX_READER_ARCHIVES, resolveArchiveInput } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';

export type ReaderParams = { sha: string | null; archives: string[] } | { error: string };

/** Validate `/reader` parameters: only `sha` (once) and repeated `archive` inputs. */
export function parseReaderParams(params: URLSearchParams): ReaderParams {
  let sha: string | null = null;
  const archives: string[] = [];
  for (const [name, value] of params) {
    if (name === 'sha') {
      if (sha !== null) return { error: 'The sha parameter may appear only once.' };
      if (!DIGEST_RE.test(value)) return { error: 'sha must be a bare publication digest: 64 lowercase hexadecimal characters.' };
      sha = value;
    } else if (name === 'archive') {
      const descriptor = resolveArchiveInput(value);
      if (descriptor === null) return { error: 'Enter an archive domain, GitHub or Hugging Face repository, or HTTPS descriptor URL.' };
      if (archives.includes(descriptor)) return { error: 'Each archive URL may appear only once.' };
      archives.push(descriptor);
      if (archives.length > MAX_READER_ARCHIVES) return { error: `At most ${MAX_READER_ARCHIVES} archive URLs are accepted.` };
    } else {
      return { error: 'Unsupported parameter. The reader accepts only sha and archive.' };
    }
  }
  if (archives.length && sha === null) return { error: 'An archive requires the expected publication ID in sha.' };
  return { sha, archives };
}

function readerHeaders(): { noindex: true; cacheControl: string } {
  return { noindex: true, cacheControl: 'no-store' };
}

export async function readerRoute(url: URL, config: () => Config, assetVersion: string, deps: Deps): Promise<Response> {
  const parsed = parseReaderParams(url.searchParams);
  if ('error' in parsed) {
    const body = messagePage({
      title: 'Invalid reader link',
      heading: 'Invalid reader link',
      body: html`<p>${parsed.error}</p><p><a href="/reader">Open the reader</a></p>`,
      assetVersion,
    });
    return htmlResponse(body, { status: 400, ...readerHeaders() });
  }
  if (parsed.sha !== null) {
    // Publication blocks apply even to explicit archives.
    let state: unknown;
    try {
      const result = await new Supabase(config(), deps).rpc('publication_page_state', { id: parsed.sha });
      state = (result as { state?: unknown } | null)?.state;
      if (typeof state !== 'string') throw new UpstreamError('invalid publication_page_state');
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      const body = messagePage({
        title: 'Temporarily unavailable',
        heading: 'Temporarily unavailable',
        body: html`<p>The reader cannot check this publication’s availability right now. Please retry shortly.</p>`,
        assetVersion,
      });
      return htmlResponse(body, { status: 503, ...readerHeaders(), headers: { 'Retry-After': '30' } });
    }
    if (state === 'blocked') {
      const body = messagePage({
        title: 'Publication unavailable',
        heading: 'Publication unavailable',
        body: html`<p>This publication is not available on ${BRAND}.</p>`,
        assetVersion,
      });
      return htmlResponse(body, { status: 410, ...readerHeaders() });
    }
  }
  return htmlResponse(readerShell(assetVersion), { status: 200, ...readerHeaders() });
}

export function readerShell(assetVersion: string): string {
  return page({
    title: 'Reader · sciscape',
    noindex: true,
    page: 'reader',
    scripts: ['/assets/reader.js'],
    assetVersion,
    body: html`<a class="back" href="/">← All publications</a>
<article id="content" class="publication reader-page">
<div class="publication-heading" data-reader-heading>
<h1>Open a publication</h1>
<p class="abstract">Read a signed publication from an archive or a ZIP on your computer.</p>
</div>
<div class="layout reader-layout">
<section id="reader-app" class="reader" data-sci-mode="reader" aria-live="polite">
<noscript><p class="problem">The reader needs JavaScript to verify publications.</p></noscript>
</section>
<aside class="record reader-sidebar" aria-label="Publication details"><div data-reader-sidebar></div></aside>
</div>
</article>`,
  });
}
