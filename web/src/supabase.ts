/**
 * Supabase access with the anon key only: PostgREST catalog views (sciscape_catalog_v1),
 * Worker lookup RPCs (sciscape_worker_v1), and Edge Function forwarding.
 */
import type { Config, Deps } from './env.ts';
import { apiHeaders, jsonError, serviceUnavailable } from './http.ts';
import {
  asCampaignFieldActivity,
  type CampaignField,
  type CampaignFieldActivity,
  type CampaignInfo,
  type CampaignScopeSuggestion,
  FIELD_ACTIVITY_LIMIT,
  isCampaignScopeSuggestion,
} from './shared/campaign-scope.ts';
import { isDigest } from './shared/ids.ts';

export const CATALOG_PROFILE = 'sciscape_catalog_v1';
export const WORKER_PROFILE = 'sciscape_worker_v1';
export const CATALOG_VIEWS = [
  'publications',
  'citations',
  'citation_counts',
  'totals',
  'ratings',
  'rating_details',
  'votes',
  'domain_votes',
  'account_votes',
] as const;
export type CatalogView = (typeof CATALOG_VIEWS)[number];
type CatalogPhase = 'totals' | 'search';

/** Public submission routes and their Edge Functions. */
export const SUBMIT_FUNCTIONS: Readonly<Record<string, string>> = {
  publication: 'submit-publication',
  key_revocation: 'submit-key-revocation',
  timestamp: 'submit-timestamp',
  report: 'submit-report',
  vote: 'submit-vote',
  rating: 'submit-rating',
};

/** Largest request body forwarded to an Edge Function. */
export const MAX_SUBMIT_BODY_BYTES = 1024 * 1024;
const RPC_TIMEOUT_MS = 10_000;
const FUNCTION_TIMEOUT_MS = 150_000;

export type CampaignMembership = 'included' | 'contributed';

/** One node of the campaign page map: the campaign itself or an immediate subcampaign. */
export interface CampaignMemberGroup {
  campaign_id: string;
  included: number;
  contributed: number;
  total: number;
  papers: (Record<string, unknown> & { id: string; membership: CampaignMembership })[];
}

export interface CampaignMemberPreviews {
  counts: { included: number; contributed: number; total: number };
  groups: CampaignMemberGroup[];
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function optionalDigestList(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(isDigest));
}

/** PostgreSQL query_canceled, which PostgREST returns for a statement timeout. */
const STATEMENT_TIMEOUT = '57014';
const QUERY_HINT = 'Retry later, or narrow the query: filter by id or accepted_at, select fewer columns, or lower the limit.';

/** The PostgREST error code of a failed response, read from a bounded JSON body. */
async function upstreamErrorCode(response: Response): Promise<string | null> {
  try {
    const text = await response.text();
    if (text.length > 4096) return null;
    const code = (JSON.parse(text) as { code?: unknown }).code;
    return typeof code === 'string' && /^[A-Z0-9]{5,8}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

/** PostgREST-shaped catalog error with `Retry-After`; never includes upstream details. */
export function catalogFailure(request: Request, status: number, error: { code: string; message: string; hint: string | null }): Response {
  const out = apiHeaders();
  out.set('Content-Type', 'application/json; charset=utf-8');
  out.set('Cache-Control', 'no-store');
  out.set('Retry-After', '30');
  const body = { code: error.code, message: error.message, details: null, hint: error.hint };
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(body), { status, headers: out });
}

/** A database or PostgREST failure. Callers map it to `503` without exposing details. */
export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

/** A domain error raised by scoped campaign search (unknown scope or oversized graph). */
export class ScopeError extends Error {
  constructor(
    readonly code: 'unknown_campaign_scope' | 'scope_too_large',
    readonly httpStatus: 404 | 422,
    message: string,
  ) {
    super(message);
  }
}

export class Supabase {
  private readonly versionsMemo = new Map<boolean, Record<string, unknown>>();

  constructor(
    readonly config: Config,
    readonly deps: Deps,
  ) {}

  getMemoizedVersions(homepage: boolean): Record<string, unknown> | undefined {
    return this.versionsMemo.get(homepage);
  }

  setMemoizedVersions(homepage: boolean, value: Record<string, unknown>): void {
    this.versionsMemo.set(homepage, value);
  }

  private restHeaders(profile: string): Headers {
    const headers = new Headers();
    headers.set('apikey', this.config.anonKey);
    headers.set('Accept', 'application/json');
    headers.set('Accept-Profile', profile);
    return headers;
  }

  private async getJson(url: string, profile: string, phase?: CatalogPhase, body?: string): Promise<unknown> {
    let response: Response;
    const headers = this.restHeaders(profile);
    if (body !== undefined) {
      headers.set('Content-Type', 'application/json');
      headers.set('Content-Profile', profile);
    }
    try {
      response = await this.deps.fetch(url, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });
    } catch (error) {
      throw this.readError(url, profile, `fetch failed: ${error instanceof Error ? error.name : 'error'}`, 0, phase);
    }
    if (response.status !== 200) {
      if (phase === 'search' && response.status >= 400 && response.status < 600) {
        let errCode: string | null = null;
        try {
          const errBody = (await response.json()) as { code?: unknown } | null;
          if (typeof errBody?.code === 'string') errCode = errBody.code;
        } catch {
          // fall through to generic upstream error
        }
        if (errCode === 'P0002') {
          throw new ScopeError('unknown_campaign_scope', 404, 'Unknown campaign or field scope.');
        }
        if (errCode === '54000') {
          throw new ScopeError('scope_too_large', 422, 'Campaign scope exceeds the maximum number of reachable charters.');
        }
      } else {
        await response.body?.cancel();
      }
      throw this.readError(url, profile, `PostgREST returned ${response.status}`, response.status, phase);
    }
    try {
      return await response.json();
    } catch {
      throw this.readError(url, profile, 'PostgREST returned invalid JSON', 0, phase);
    }
  }

  private readError(url: string, profile: string, reason: string, status = 0, phase?: CatalogPhase): UpstreamError {
    // Log the failing operation without request headers, query values, or response bodies.
    console.error('sciscape upstream read failed', { path: new URL(url).pathname, profile, ...(phase ? { phase } : {}), status, reason });
    return new UpstreamError(reason, status);
  }

  /** `GET /rest/v1/rpc/<fn>?args` under sciscape_worker_v1. */
  rpc(fn: string, args: Record<string, string> = {}, extra: [string, string][] = []): Promise<unknown> {
    const url = new URL(`${this.config.supabaseUrl}/rest/v1/rpc/${fn}`);
    for (const [name, value] of Object.entries(args)) url.searchParams.set(name, value);
    for (const [name, value] of extra) url.searchParams.append(name, value);
    return this.getJson(url.href, WORKER_PROFILE);
  }

  searchCatalog(query: Record<string, unknown>): Promise<unknown> {
    return this.getJson(`${this.config.supabaseUrl}/rest/v1/rpc/search_catalog`, WORKER_PROFILE, 'search', JSON.stringify({ p: query }));
  }

  /** Batch `publication_page_states(ids)` lookup; returns null if an older DB does not expose it yet. */
  async publicationPageStates(ids: string[]): Promise<Record<string, 'catalog' | 'lookup_only' | 'unknown' | 'blocked'> | null> {
    if (ids.length === 0) return {};
    try {
      const result = await this.getJson(
        `${this.config.supabaseUrl}/rest/v1/rpc/publication_page_states`,
        WORKER_PROFILE,
        undefined,
        JSON.stringify({ ids }),
      );
      if (!result || typeof result !== 'object' || Array.isArray(result)) {
        throw new UpstreamError('Invalid publication_page_states response');
      }
      const out: Record<string, 'catalog' | 'lookup_only' | 'unknown' | 'blocked'> = {};
      for (const [id, state] of Object.entries(result as Record<string, unknown>)) {
        if (state === 'catalog' || state === 'lookup_only' || state === 'unknown' || state === 'blocked') {
          out[id] = state;
        } else {
          throw new UpstreamError('Invalid publication_page_states entry');
        }
      }
      return out;
    } catch (error) {
      if (error instanceof UpstreamError && error.status === 404) return null;
      throw error;
    }
  }

  async campaignCatalog(
    kind: 'roots' | 'featured' | 'branches' | 'papers' | 'workflows',
    limit: number,
    options: {
      targets?: string[];
      before?: { accepted_at: string; id: string } | null;
      field?: string;
    } = {},
  ): Promise<Record<string, unknown>[]> {
    const args: Record<string, string> = { p_kind: kind, p_limit: String(limit) };
    if (options.targets?.length) args.p_targets = `{${options.targets.map((id) => `sci:sha256:${id}`).join(',')}}`;
    if (options.before) {
      args.p_before_at = options.before.accepted_at;
      args.p_before_id = options.before.id;
    }
    if (options.field) args.p_field = options.field;
    const rows = await this.rpc('campaign_catalog', args);
    if (!Array.isArray(rows)) throw new UpstreamError('Invalid campaign catalog response');
    return rows.filter((row): row is Record<string, unknown> => row !== null && typeof row === 'object');
  }

  async campaignDirectoryPage(
    limit: number,
    field: string | null,
    before: { count: number; accepted_at: string; id: string; asOf: string } | null,
  ): Promise<{ asOf: string; rows: (Record<string, unknown> & { id: string; accepted_at: string; papers_24h: number })[] }> {
    const args: Record<string, string> = { p_limit: String(limit) };
    if (field) args.p_field = field;
    if (before) {
      args.p_as_of = before.asOf;
      args.p_before_count = String(before.count);
      args.p_before_at = before.accepted_at;
      args.p_before_id = before.id;
    }
    const result = (await this.rpc('campaign_directory_page', args)) as { as_of?: unknown; rows?: unknown } | null;
    if (
      typeof result?.as_of !== 'string' ||
      !Number.isFinite(Date.parse(result.as_of)) ||
      !Array.isArray(result.rows) ||
      result.rows.length > limit ||
      result.rows.some(
        (row) =>
          !row ||
          !isDigest(row.id) ||
          typeof row.accepted_at !== 'string' ||
          !Number.isFinite(Date.parse(row.accepted_at)) ||
          !Number.isSafeInteger(row.papers_24h) ||
          row.papers_24h < 0,
      )
    )
      throw new UpstreamError('Invalid campaign directory response');
    return { asOf: result.as_of, rows: result.rows };
  }

  async campaignTree(roots: string[]): Promise<{ rows: Record<string, unknown>[]; partial: boolean }> {
    const result = (await this.rpc('campaign_tree', { p_roots: `{${roots.join(',')}}` })) as {
      rows?: unknown;
      partial?: unknown;
    } | null;
    if (!Array.isArray(result?.rows) || typeof result.partial !== 'boolean') {
      throw new UpstreamError('Invalid campaign tree response');
    }
    return {
      rows: result.rows.filter((row): row is Record<string, unknown> => row !== null && typeof row === 'object'),
      partial: result.partial,
    };
  }

  async campaignBranchPapers(
    id: string,
    limit: number,
    before: { accepted_at: string; id: string } | null,
  ): Promise<Record<string, unknown>[]> {
    const args: Record<string, string> = { p_id: id, p_limit: String(limit) };
    if (before) {
      args.p_before_at = before.accepted_at;
      args.p_before_id = before.id;
    }
    const result = (await this.rpc('campaign_branch_papers', args)) as { papers?: unknown } | null;
    if (
      !Array.isArray(result?.papers) ||
      result.papers.length > limit ||
      result.papers.some((row) => !row || typeof row !== 'object' || !isDigest(row.id))
    ) {
      throw new UpstreamError('Invalid campaign branch papers response');
    }
    return result.papers;
  }

  /** Branch papers that cite a charter (contributed) or that a charter cites (included), newest first. */
  async campaignMemberPapers(
    id: string,
    limit: number,
    before: { accepted_at: string; id: string } | null,
  ): Promise<Record<string, unknown>[]> {
    const args: Record<string, string> = { p_id: id, p_limit: String(limit) };
    if (before) {
      args.p_before_at = before.accepted_at;
      args.p_before_id = before.id;
    }
    const result = (await this.rpc('campaign_member_papers', args)) as { papers?: unknown } | null;
    if (
      !Array.isArray(result?.papers) ||
      result.papers.length > limit ||
      result.papers.some(
        (row) =>
          !row ||
          typeof row !== 'object' ||
          !isDigest(row.id) ||
          !optionalDigestList(row.included_by) ||
          !optionalDigestList(row.contributes_to),
      )
    ) {
      throw new UpstreamError('Invalid campaign member papers response');
    }
    return result.papers;
  }

  /** Branch member counts and short per-campaign paper lists for the campaign page map. */
  async campaignMemberPreviews(id: string): Promise<CampaignMemberPreviews | null> {
    const result = (await this.rpc('campaign_member_previews', { p_id: id })) as {
      counts?: Record<string, unknown>;
      groups?: unknown;
    } | null;
    if (result === null) return null;
    const counts = result?.counts;
    if (
      !counts ||
      !isCount(counts.included) ||
      !isCount(counts.contributed) ||
      !isCount(counts.total) ||
      !Array.isArray(result.groups) ||
      result.groups.some(
        (group) =>
          !group ||
          !isDigest(group.campaign_id) ||
          !isCount(group.included) ||
          !isCount(group.contributed) ||
          !isCount(group.total) ||
          !Array.isArray(group.papers) ||
          group.papers.some(
            (paper: unknown) =>
              !paper ||
              typeof paper !== 'object' ||
              !isDigest((paper as { id?: unknown }).id) ||
              !['included', 'contributed'].includes(String((paper as { membership?: unknown }).membership)),
          ),
      )
    ) {
      throw new UpstreamError('Invalid campaign member previews response');
    }
    return result as CampaignMemberPreviews;
  }

  async campaignFields(): Promise<CampaignField[]> {
    const rows = await this.rpc('campaign_fields');
    if (!Array.isArray(rows)) throw new UpstreamError('Invalid campaign fields response');
    return rows.filter(
      (row): row is CampaignField => row !== null && typeof row === 'object' && typeof (row as { slug?: unknown }).slug === 'string',
    );
  }

  async campaignScope(scope: string): Promise<{ label: string; canonical_id: string | null } | null> {
    const result = await this.rpc('campaign_scope', { p_scope: scope });
    if (result === null) return null;
    if (typeof result === 'object' && result !== null) {
      const { label, canonical_id } = result as { label?: unknown; canonical_id?: unknown };
      if (typeof label === 'string' && (canonical_id === null || isDigest(canonical_id))) return { label, canonical_id };
    }
    throw new UpstreamError('Invalid campaign scope response');
  }

  async campaignSuggestions(query: string): Promise<CampaignScopeSuggestion[]> {
    const result = await this.rpc('campaign_suggestions', { p_query: query });
    if (!Array.isArray(result) || !result.every(isCampaignScopeSuggestion))
      throw new UpstreamError('Invalid campaign suggestions response');
    return result;
  }

  async campaignFieldActivity(): Promise<CampaignFieldActivity | null> {
    const result = await this.rpc('campaign_field_activity', {
      p_limit: String(FIELD_ACTIVITY_LIMIT),
    });
    if (result === null) return null;
    const activity = asCampaignFieldActivity(result);
    if (!activity) throw new UpstreamError('Invalid field activity response');
    return activity;
  }

  async campaignInfo(
    id: string,
    options: { limit?: number; before?: { accepted_at: string; id: string } | null } = {},
  ): Promise<CampaignInfo | null> {
    const args: Record<string, string> = { p_id: id };
    if (options.limit !== undefined) args.p_limit = String(options.limit);
    if (options.before) {
      args.p_before_at = options.before.accepted_at;
      args.p_before_id = options.before.id;
    }
    const result = await this.rpc('campaign_info', args);
    if (result === null) return null;
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      throw new UpstreamError('Invalid campaign info response');
    }
    return result as CampaignInfo;
  }

  /** Server-side catalog query (the Worker's own reads for pages). */
  async catalog(view: CatalogView, params: [string, string][], phase?: CatalogPhase): Promise<Record<string, unknown>[]> {
    const url = new URL(`${this.config.supabaseUrl}/rest/v1/${view}`);
    for (const [name, value] of params) url.searchParams.append(name, value);
    const body = await this.getJson(url.href, CATALOG_PROFILE, phase);
    if (!Array.isArray(body)) throw this.readError(url.href, CATALOG_PROFILE, 'catalog response is not an array', 0, phase);
    return body.filter((row): row is Record<string, unknown> => row !== null && typeof row === 'object');
  }

  /**
   * Forward a client catalog request (GET or HEAD) to PostgREST. The query string is passed
   * unchanged; the profile is forced; only an allowlist of headers crosses in either direction.
   */
  async forwardCatalog(request: Request, view: CatalogView, search: string): Promise<Response> {
    const headers = this.restHeaders(CATALOG_PROFILE);
    const accept = request.headers.get('Accept');
    if (accept && /^[\w.+*/ ,;=-]{1,200}$/.test(accept)) headers.set('Accept', accept);
    for (const name of ['Range', 'Range-Unit']) {
      const value = request.headers.get(name);
      if (value && value.length <= 100) headers.set(name, value);
    }
    const prefer = filterPrefer(request.headers.get('Prefer'));
    if (prefer) headers.set('Prefer', prefer);
    let upstream: Response;
    try {
      upstream = await this.deps.fetch(`${this.config.supabaseUrl}/rest/v1/${view}${search}`, {
        method: request.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        return catalogFailure(request, 504, {
          code: 'catalog_timeout',
          message: `Catalog query did not finish within ${RPC_TIMEOUT_MS / 1000} seconds`,
          hint: QUERY_HINT,
        });
      }
      return serviceUnavailable('Catalog temporarily unavailable');
    }
    if (upstream.status >= 500 || upstream.status === 401 || upstream.status === 403) {
      // Sanitized native error: never pass through internal details or credentials problems.
      // A statement timeout is the one cause named, since the client can change the query.
      let code: string | null = null;
      if (upstream.status >= 500) {
        const proxyStatus = upstream.headers.get('Proxy-Status');
        // HEAD has no JSON body. PostgREST puts the SQLSTATE in this parameter.
        const proxyError = proxyStatus?.match(/;\s*error\s*=\s*([A-Z0-9]{5,8})(?=\s*(?:[;,]|$))/)?.[1];
        if (proxyError === STATEMENT_TIMEOUT) {
          code = proxyError;
          await upstream.body?.cancel();
        } else {
          code = await upstreamErrorCode(upstream);
        }
      } else {
        await upstream.body?.cancel();
      }
      if (code === STATEMENT_TIMEOUT) {
        return catalogFailure(request, 504, {
          code: STATEMENT_TIMEOUT,
          message: 'Catalog query exceeded the database statement timeout',
          hint: QUERY_HINT,
        });
      }
      return catalogFailure(request, 503, { code: 'PGRST000', message: 'Catalog temporarily unavailable', hint: null });
    }
    const out = apiHeaders();
    for (const name of ['Content-Type', 'Content-Range', 'Range-Unit', 'Preference-Applied', 'Content-Location']) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }
    out.set('Cache-Control', upstream.status === 200 ? 'public, max-age=15, s-maxage=30, stale-while-revalidate=60' : 'no-store');
    return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers: out });
  }

  /** Read only a named, verified file from a registered public publication. */
  async publicationFile(id: string, path: string): Promise<Response> {
    if (!this.config.gatewaySecret) return serviceUnavailable('Full-text access is not configured');
    let upstream: Response;
    try {
      upstream = await this.deps.fetch(`${this.config.supabaseUrl}/functions/v1/read-publication`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: this.config.anonKey,
          'X-Sciscape-Gateway-Secret': this.config.gatewaySecret,
        },
        body: JSON.stringify({ id, path }),
        redirect: 'manual',
        signal: AbortSignal.timeout(35_000),
      });
      if (upstream.status !== 200) {
        await upstream.body?.cancel();
        const status = [404, 410, 413].includes(upstream.status) ? upstream.status : 503;
        return jsonError(
          status,
          'file_unavailable',
          status === 413 ? 'Use the SCI reader for files larger than 16 MiB' : 'Publication file unavailable',
        );
      }
      if (upstream.headers.get('Content-Type') !== 'application/octet-stream') {
        await upstream.body?.cancel();
        return serviceUnavailable('Full-text access temporarily unavailable');
      }
      const bytes = await readBounded(upstream, 16 * 1024 * 1024);
      if (bytes === null) return serviceUnavailable('Publication file exceeds the retrieval limit');
      return new Response(bytes);
    } catch {
      return serviceUnavailable('Full-text access temporarily unavailable');
    }
  }

  /**
   * Forward a submission to an Edge Function with the gateway secret and the client IP taken
   * from `CF-Connecting-IP`. Caller-supplied forwarding headers are never forwarded.
   */
  async forwardFunction(request: Request, fn: string): Promise<Response> {
    if (!this.config.gatewaySecret) return serviceUnavailable('Submissions are not configured');
    const clientIp = request.headers.get('CF-Connecting-IP');
    if (!clientIp || !/^[0-9A-Fa-f:.]{2,45}$/.test(clientIp)) {
      return serviceUnavailable('Client address unavailable');
    }
    const declared = request.headers.get('Content-Length');
    if (declared !== null && (!/^\d{1,12}$/.test(declared) || Number(declared) > MAX_SUBMIT_BODY_BYTES)) {
      return jsonError(413, 'request_too_large', `Request bodies are limited to ${MAX_SUBMIT_BODY_BYTES} bytes`);
    }
    const body = await readBounded(request, MAX_SUBMIT_BODY_BYTES);
    if (body === null) {
      return jsonError(413, 'request_too_large', `Request bodies are limited to ${MAX_SUBMIT_BODY_BYTES} bytes`);
    }
    const headers = new Headers();
    const contentType = request.headers.get('Content-Type');
    if (contentType && contentType.length <= 300) headers.set('Content-Type', contentType);
    headers.set('Accept', 'application/json');
    headers.set('apikey', this.config.anonKey);
    headers.set('X-Sciscape-Gateway-Secret', this.config.gatewaySecret);
    headers.set('X-Sciscape-Client-IP', clientIp);
    let upstream: Response;
    try {
      upstream = await this.deps.fetch(`${this.config.supabaseUrl}/functions/v1/${fn}`, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(FUNCTION_TIMEOUT_MS),
      });
    } catch {
      return serviceUnavailable('Submission service temporarily unavailable');
    }
    const upstreamType = upstream.headers.get('Content-Type') ?? '';
    const isJson = /^application\/json\b/i.test(upstreamType);
    if (!isJson || upstream.status < 200 || (upstream.status >= 300 && upstream.status < 400)) {
      // Platform errors (gateway HTML, cold-start failures) never reach clients verbatim.
      await upstream.body?.cancel();
      return serviceUnavailable('Submission service temporarily unavailable');
    }
    const out = apiHeaders();
    out.set('Content-Type', upstreamType);
    out.set('Cache-Control', 'no-store');
    const retryAfter = upstream.headers.get('Retry-After');
    if (retryAfter && /^\d{1,6}$/.test(retryAfter)) out.set('Retry-After', retryAfter);
    return new Response(upstream.body, { status: upstream.status, headers: out });
  }
}

/** Keep only harmless PostgREST preferences (counting and filter handling). */
export function filterPrefer(value: string | null): string | null {
  if (!value) return null;
  const allowed = value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => /^(count=(exact|planned|estimated)|handling=(strict|lenient))$/.test(part));
  return allowed.length ? allowed.join(', ') : null;
}

/** Read a request body up to `limit` bytes; null if it is larger. */
async function readBounded(request: Request | Response, limit: number): Promise<ArrayBuffer | null> {
  if (request.body === null) return new ArrayBuffer(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

/** Decode the base64 text returned by `revocation_file` / `timestamp_file`. */
export function decodeBase64(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) throw new UpstreamError('invalid base64 from database');
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
