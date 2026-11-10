/**
 * Identifier and URL policy shared by the Worker and the browser code.
 * Everything here is pure (no DOM, no Worker globals).
 */

/** Bare publication digest (SCI protocol §8.1.1): 64 lowercase hex characters. */
export const DIGEST_RE = /^[0-9a-f]{64}$/;
/** Publication-hash prefix accepted by `/p/{prefix}`. */
export const PAGE_PREFIX_RE = /^[0-9a-f]{12,63}$/;
/** Catalog `prefix` filter on `/`. */
export const FILTER_PREFIX_RE = /^[0-9a-f]{1,63}$/;
/** Category scheme (SCI protocol §4.1). */
export const SCHEME_RE = /^[a-z][a-z0-9.-]{0,63}$/;
/**
 * Canonical base64url `x` of an Ed25519 key (32 bytes → 43 characters). The final character
 * carries only 4 data bits, so it must have zero low-order padding bits (SCI protocol §5.1).
 */
export const KEY_X_RE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
/** Revocation files served by the revocation lookup route (SCI protocol §5.3, §8.1.2). */
export const REVOCATION_FILES = ['revocation.json', 'revocation.json.sig', 'revocation.json.sig.tsr'] as const;
export type RevocationFile = (typeof REVOCATION_FILES)[number];

export function isDigest(value: unknown): value is string {
  return typeof value === 'string' && DIGEST_RE.test(value);
}

export function isKeyX(value: unknown): value is string {
  return typeof value === 'string' && KEY_X_RE.test(value);
}

export function isRevocationFile(value: string): value is RevocationFile {
  return (REVOCATION_FILES as readonly string[]).includes(value);
}

/** Maximum number of `archive` parameters accepted by `/reader`. */
export const MAX_READER_ARCHIVES = 8;
export const MAX_URL_LENGTH = 2048;

/**
 * Reader URL policy for archive descriptor URLs: absolute HTTPS, a host, no credentials,
 * bounded length. Returns the URL unchanged (not re-serialized) or null.
 */
export function checkArchiveUrl(value: string): string | null {
  if (value.length === 0 || value.length > MAX_URL_LENGTH) return null;
  // Reject whitespace and control characters outright; URL parsing would silently strip some.
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname === '' || url.username !== '' || url.password !== '') return null;
  if (!value.toLowerCase().startsWith('https://')) return null;
  return value;
}

/** Resolve a reader archive input to its standard descriptor location (SCI §8.2.1).
 * Explicit descriptor URLs keep their path, query, and fragment unchanged.
 * Repository SSH addresses are only shorthand; the reader always fetches over HTTPS.
 */
export function resolveArchiveInput(input: string): string | null {
  let value = input.trim();
  if (!value || value.length > MAX_URL_LENGTH || /[\s\u0000-\u001f\u007f\\]/.test(value)) return null;
  value = value.replace(/^git@(github\.com|hf\.co|huggingface\.co):/i, 'https://$1/');
  value = value.replace(/^ssh:\/\/git@(github\.com|hf\.co|huggingface\.co)\//i, 'https://$1/');
  if (!/^https:\/\//i.test(value)) {
    // A bare hostname may include a port and path, but never a scheme or credentials.
    if (!/^(?:[a-z0-9-]+\.)+[a-z0-9-]+(?::[0-9]+)?(?:[/?#]|$)/i.test(value)) return null;
    value = `https://${value}`;
  }
  if (checkArchiveUrl(value) === null) return null;
  const url = new URL(value);
  if (!url.search && !url.hash) {
    const path = url.pathname.replace(/\/+$/, '');
    let repository: RegExpExecArray | null = null;
    if (url.host === 'github.com') {
      repository = /^\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(path);
      if (repository) {
        const repo = repository[2]?.replace(/\.git$/, '');
        if (!repo || repo === '.' || repo === '..') return null;
        return checkArchiveUrl(`https://raw.githubusercontent.com/${repository[1]}/${repo}/main/sci/archive.json`);
      }
    } else if (url.host === 'huggingface.co' || url.host === 'hf.co') {
      repository = /^\/(datasets\/|spaces\/)?([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/.exec(path);
      if (repository) {
        const repo = repository[3]?.replace(/\.git$/, '');
        if (!repo || repo === '.' || repo === '..') return null;
        return checkArchiveUrl(`https://huggingface.co/${repository[1] ?? ''}${repository[2]}/${repo}/resolve/main/sci/archive.json`);
      }
    }
    if (path === '') return checkArchiveUrl(`${url.origin}/.well-known/sci/archive.json`);
  }
  return value;
}

/** Build a `/reader` URL. Throws if the inputs violate the reader URL policy. */
export function readerPath(sha: string, archives: readonly string[] = []): string {
  if (!isDigest(sha)) throw new Error('invalid publication id');
  const params = new URLSearchParams();
  params.set('sha', sha);
  for (const archive of archives) {
    if (resolveArchiveInput(archive) === null) throw new Error('invalid archive URL');
    params.append('archive', archive);
  }
  return `/reader?${params.toString()}`;
}

export function publicationPath(id: string): string {
  if (!isDigest(id)) throw new Error('invalid publication id');
  return `/p/${id}`;
}

/** `http(s)` URL suitable for an outbound link (no credentials, no other schemes), or null. */
export function safeExternalUrl(value: string): string | null {
  if (value.length > MAX_URL_LENGTH || /[\s\u0000-\u001f\u007f]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.hostname === '') return null;
  if (url.username !== '' || url.password !== '') return null;
  return url.href;
}

/** Display form of a key `x`: first 12 characters and an ellipsis. */
export function shortKey(x: string): string {
  return x.length > 16 ? `${x.slice(0, 12)}…` : x;
}

export type CitationLink = { kind: 'sci'; id: string } | { kind: 'doi'; href: string } | { kind: 'url'; href: string } | { kind: 'text' };

/**
 * Classify a citation target for display. DOI names are expected already decoded by the caller
 * (`doiName`), so this module stays independent of the SCI library.
 */
export function citationLink(target: string, doiName: string | null): CitationLink {
  const sci = /^sci:sha256:([0-9a-f]{64})$/.exec(target);
  if (sci?.[1]) return { kind: 'sci', id: sci[1] };
  if (doiName !== null) {
    const encoded = doiName
      .split('/')
      .map((part) => encodeURIComponent(part))
      .join('/');
    return { kind: 'doi', href: `https://doi.org/${encoded}` };
  }
  const href = safeExternalUrl(target);
  return href ? { kind: 'url', href } : { kind: 'text' };
}

/** File types the reader renders inline (SCI display items). */
export function displayKind(path: string): 'png' | 'jpeg' | 'markdown' | 'text' | 'download' {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'jpeg';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.txt')) return 'text';
  return 'download';
}

export interface DisplayItemLike {
  readonly path: string;
  readonly caption?: string;
}

/** First PNG or JPEG display item (home-page previews). */
export function firstPreviewImage(display: unknown): DisplayItemLike | null {
  if (!Array.isArray(display)) return null;
  for (const item of display) {
    if (item && typeof item === 'object' && typeof (item as { path?: unknown }).path === 'string') {
      const path = (item as { path: string }).path;
      const kind = displayKind(path);
      if (kind === 'png' || kind === 'jpeg') {
        const caption = (item as { caption?: unknown }).caption;
        return typeof caption === 'string' ? { path, caption } : { path };
      }
    }
  }
  return null;
}

/** Human-readable aliases only for standard archive descriptor locations. Links keep the exact URL. */
export function archiveLabel(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return value;
    if (url.hostname === 'raw.githubusercontent.com') {
      const match = /^\/([^/]+)\/([^/]+)\/main\/sci\/archive\.json$/.exec(url.pathname);
      if (match) return `github.com/${match[1]}/${match[2]}`;
    }
    if (url.hostname === 'huggingface.co' || url.hostname === 'hf.co') {
      const match = /^\/((?:(?:datasets|spaces)\/)?[^/]+\/[^/]+)\/(?:raw|resolve)\/main\/sci\/archive\.json$/.exec(url.pathname);
      if (match) return `huggingface.co/${match[1]}`;
    }
    return value;
  } catch {
    return value;
  }
}
