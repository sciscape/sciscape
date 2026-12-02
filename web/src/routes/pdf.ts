import type { Config, Deps } from '../env.ts';
import { accountStatuses, asAccounts, asStrings, keyX, publisherNameFor } from '../html/components.ts';
import { html, isoTime } from '../html/html.ts';
import { messagePage } from '../html/layout.ts';
import { htmlResponse, PAGE_CSP } from '../http.ts';
import { DIGEST_RE, PAGE_PREFIX_RE } from '../shared/ids.ts';
import { Supabase } from '../supabase.ts';
import { pageState, prefixRoute } from './publication.ts';

/** Only the catalog snapshot is served here. The browser retrieves and verifies the paper files. */
export async function pdfRoute(url: URL, segment: string, config: Config, deps: Deps): Promise<Response> {
  if (PAGE_PREFIX_RE.test(segment)) return prefixRoute(url, segment, config, deps, (id) => `/pdf/${id}`);
  const problem = (status: number, heading: string) =>
    htmlResponse(
      messagePage({
        title: heading,
        heading,
        body: html`<p><a href="/">Open the catalog</a></p>`,
        assetVersion: config.assetVersion,
      }),
      { status, noindex: true, cacheControl: 'no-store' },
    );
  if (!DIGEST_RE.test(segment)) return problem(400, 'Invalid publication link');
  const sb = new Supabase(config, deps);
  const state = await pageState(sb, segment);
  if (state !== 'catalog') return problem(state === 'blocked' ? 410 : 404, 'Publication unavailable');
  const [row] = await sb.catalog('publications', [
    ['select', 'id,title,public_key,descriptors,admission_accounts,current_accounts,publisher_names,revoked,proven_at'],
    ['id', `eq.${segment}`],
    ['limit', '1'],
  ]);
  if (row?.id !== segment) return problem(404, 'Publication unavailable');
  const signerKey = keyX(row.public_key);
  if (!signerKey) return problem(503, 'Catalog temporarily unavailable');
  const accounts = accountStatuses(asAccounts(row.admission_accounts), asAccounts(row.current_accounts)).flatMap((s) => {
    const { type, id } = s.account;
    if (type !== 'domain' && type !== 'github' && type !== 'huggingface') return [];
    return [
      {
        ...(type === 'domain' ? { domain: id } : { type, id }),
        name: publisherNameFor(s, row.publisher_names)?.name,
        status: s.current ? 'current' : 'at-admission',
      },
    ];
  });
  const context = {
    digest: segment,
    signerKey,
    accounts,
    revoked: row.revoked === true,
    provenAt: isoTime(row.proven_at) || undefined,
  };
  const args = { id: segment, descriptors: asStrings(row.descriptors), context };
  const response = htmlResponse(
    html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${String(row.title ?? segment)} · PDF</title>
<link rel="alternate" type="text/markdown" href="/p/${segment}/README.md">
<link rel="stylesheet" href="/assets/style.css?v=${config.assetVersion}"></head>
<body class="pdf-viewer" data-paper="${JSON.stringify(args)}"><div class="pdf-feedback"><p role="status">Opening paper…</p><noscript>The PDF viewer needs JavaScript. The full paper text does not.</noscript><a href="/p/${segment}/README.md">Read full paper (Markdown, no JavaScript)</a> · <a id="paper-download" hidden>Download PDF</a> <a href="/p/${segment}">Back to publication</a> · <a href="/reader?sha=${segment}">Open SCI reader</a></div>
<div id="paper-viewport"><iframe title="Publication PDF" hidden></iframe></div><script type="module" src="/assets/pdf.js?v=${config.assetVersion}"></script></body></html>`
      .value,
    { noindex: true, cacheControl: 'no-store' },
  );
  response.headers.set('Content-Security-Policy', `${PAGE_CSP}; frame-src blob:; worker-src 'self'`);
  return response;
}
