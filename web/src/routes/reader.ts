/** `GET /reader`: publication view or inline opening form. */
import type { Config, Deps } from '../env.ts';
import { html } from '../html/html.ts';
import { page, READER_NAV } from '../html/layout.ts';
import { htmlResponse, redirect } from '../http.ts';
import { DIGEST_RE, MAX_READER_ARCHIVES, PAGE_PREFIX_RE, readerPath, resolveArchiveInput } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';
import { lookupPrefix, pageState, renderCatalogPage } from './publication.ts';

export type ReaderParams = { sha: string | null; archives: string[] } | { error: string };

/** Validate `/reader` parameters: only `sha` (once) and repeated `archive` inputs. */
export function parseReaderParams(params: URLSearchParams): ReaderParams {
  let sha: string | null = null;
  const archives: string[] = [];
  for (const [name, value] of params) {
    if (name === 'sha') {
      if (sha !== null) return { error: 'The sha parameter may appear only once.' };
      if (!DIGEST_RE.test(value) && !PAGE_PREFIX_RE.test(value))
        return { error: 'Enter a publication ID or a prefix of 12–64 lowercase hexadecimal characters.' };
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

export async function readerRoute(url: URL, config: () => Config, assetVersion: string, deps: Deps): Promise<Response> {
  const shell = (status = 200, error = '') =>
    htmlResponse(readerShell(assetVersion, error, status === 410 || status === 503), {
      status,
      noindex: true,
      cacheControl: 'no-store',
      ...(status === 503 && { headers: { 'Retry-After': '30' } }),
    });
  const parsed = parseReaderParams(url.searchParams);
  if ('error' in parsed) return shell(400, parsed.error);
  const { sha, archives } = parsed;
  if (!sha) return shell();
  const cfg = config();
  const sb = new Supabase(cfg, deps);
  try {
    if (PAGE_PREFIX_RE.test(sha)) {
      const { matches, hasMore } = await lookupPrefix(sb, sha);
      const first = matches[0];
      if (!first)
        return shell(
          404,
          archives.length
            ? 'No registered publication matches this prefix. Enter the full 64-character ID to open it from your archive.'
            : 'No publication matches this prefix.',
        );
      if (matches.length !== 1 || hasMore) return shell(409, 'Several publications match. Enter a longer prefix.');
      return redirect(readerPath(first.id, url.searchParams.getAll('archive')), 302, { 'X-Robots-Tag': 'noindex' });
    }
    const state = await pageState(sb, sha);
    if (state === 'blocked') return shell(410, 'This publication is unavailable on sciscape.');
    if (state === 'unknown' && !archives.length)
      return shell(404, 'Publication not found. Check the ID, specify an archive, or open a local bundle.');
    if (state === 'catalog') return await renderCatalogPage(sb, sha, null, cfg, null, 'reader');
    return shell();
  } catch (error) {
    if (!(error instanceof UpstreamError)) throw error;
    return shell(503, 'The catalog is temporarily unavailable. Please try again shortly.');
  }
}

export function readerShell(assetVersion: string, error = '', unavailable = false): string {
  return page({
    title: 'Reader · sciscape',
    noindex: true,
    page: 'reader',
    heading: READER_NAV,
    scripts: ['/assets/reader.js'],
    assetVersion,
    body: html`<article id="content" class="publication">
<div class="layout reader-layout">
<section>
<div class="publication-heading" data-reader-heading><h1 class="reader-open-title">Open a publication by ID or ZIP</h1></div>
<section id="${unavailable ? 'reader-unavailable' : 'reader-app'}" class="reader" data-sci-mode="reader">
${error ? html`<p class="reader-status problem" role="alert" data-reader-error>${error}</p>` : ''}
${unavailable ? '' : html`<noscript><p class="problem">Enable JavaScript to open and verify a publication.</p></noscript>`}
</section>
</section>
<aside class="record reader-sidebar" aria-label="Publication details" hidden><div data-reader-sidebar></div></aside>
</div>
</article>`,
  });
}
