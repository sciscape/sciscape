/** Verified paper text and supporting files, usable without browser JavaScript. */
import { isValidManifestPath } from '@sci/core';
import { cached, cacheKey, cacheTag } from '../cache.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import { apiHeaders, jsonError, methodNotAllowed, optionsResponse, setCors } from '../http.ts';
import { DIGEST_RE, PAGE_PREFIX_RE } from '../shared/ids.ts';
import { Supabase } from '../supabase.ts';
import { pageState, prefixRoute } from './publication.ts';

export async function publicationFileRoute(
  request: Request,
  url: URL,
  segment: string,
  encodedPath: string,
  config: Config,
  deps: Deps,
  ctx: ExecutionContextLike,
): Promise<Response> {
  if (request.method === 'OPTIONS') return optionsResponse(request, ['GET', 'HEAD']);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD', 'OPTIONS']);
  let path: string;
  try {
    path = decodeURIComponent(encodedPath);
  } catch {
    return jsonError(400, 'invalid_path', 'Invalid publication file path');
  }
  if (!isValidManifestPath(path)) return jsonError(400, 'invalid_path', 'Invalid publication file path');
  if (PAGE_PREFIX_RE.test(segment))
    return prefixRoute(url, segment, config, deps, (id) => `/p/${id}/${path.split('/').map(encodeURIComponent).join('/')}`);
  if (!DIGEST_RE.test(segment)) return jsonError(400, 'invalid_id', 'Invalid publication ID');
  const sb = new Supabase(config, deps);
  const tag = await cacheTag(sb);
  const state = await pageState(sb, segment);
  if (state !== 'catalog') return jsonError(state === 'blocked' ? 410 : 404, 'unavailable', 'Publication unavailable');
  const key = cacheKey(config.origin, tag, `publication-file-v1:${segment}:${path}`);
  return cached(deps, ctx, key, config.htmlTtl, 'no-cache', async () => {
    const response = await sb.publicationFile(segment, path);
    if (response.status !== 200) return response;
    const headers = apiHeaders();
    const extension = path.split('.').at(-1)?.toLowerCase() ?? '';
    const text = path === 'LICENSE' || /^(md|txt|json|csv|tsv|tex|lean|v|py|r|jl|js|ts|yaml|yml|toml|sh)$/.test(extension);
    headers.set(
      'Content-Type',
      text
        ? extension === 'md'
          ? 'text/markdown; charset=utf-8'
          : 'text/plain; charset=utf-8'
        : extension === 'pdf'
          ? 'application/pdf'
          : 'application/octet-stream',
    );
    if (!text)
      headers.set('Content-Disposition', `attachment; filename="${segment}.${/^[a-z0-9]{1,8}$/.test(extension) ? extension : 'bin'}"`);
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
    headers.set('Cache-Control', 'no-cache');
    headers.set('X-Robots-Tag', 'noindex');
    headers.set('Link', `<${config.origin}/p/${segment}>; rel="canonical"`);
    headers.set('X-Sciscape-File-Verification', 'signature-and-file-hash');
    setCors(headers);
    return new Response(response.body, { headers });
  });
}
