/**
 * Per-descriptor publication retrieval with failure classification, and key
 * association (claim) retrieval under SCI protocol 6.6.
 */
import { isChatGPTSitesDomain } from "./association.ts";
import type { Deps } from "./config.ts";
import { FetchGuardError, type FetchLike, followedRedirect } from "./fetch_guard.ts";
import { VERIFICATION_BUDGET } from "./policy.ts";
import {
  type Account,
  checkAccountMethod,
  claimLocations,
  openPublication,
  type RemotePublication,
  type SciIssue,
  toIssue,
  verifyClaim,
} from "./sci.ts";

export type LocationStatus = "ok" | "unreachable" | "missing" | "invalid";

export interface LocationFailure {
  readonly status: Exclude<LocationStatus, "ok">;
  readonly detail: string;
}

/** A definitive verdict about the publication itself (not one source). */
export class PublicationRejected extends Error {
  constructor(readonly issue: SciIssue) {
    super(issue.message);
  }
}

/** Records what happened on the wire so failures can be classified per source. */
export class FetchTracker {
  networkError = false;
  blocked = false;
  directDescriptor = false;
  readonly statuses: number[] = [];
  readonly fetch: FetchLike;

  constructor(inner: FetchLike) {
    this.fetch = async (input, init) => {
      try {
        const res = await inner(input, init);
        // openPublication makes the descriptor request first for each source.
        if (!this.statuses.length) this.directDescriptor = res.status === 200 && !followedRedirect(res);
        this.statuses.push(res.status);
        return res;
      } catch (error) {
        if (error instanceof FetchGuardError && error.kind !== "dns") this.blocked = true;
        else this.networkError = true;
        throw error;
      }
    };
  }

  classify(issue: SciIssue): LocationFailure {
    const detail = issue.code.slice(0, 200);
    if (issue.outcome !== "incomplete") return { status: "invalid", detail };
    if (this.blocked) return { status: "invalid", detail: "blocked_destination" };
    const transient = this.networkError ||
      this.statuses.some((s) => s >= 500 || s === 429 || s === 408);
    if (transient) return { status: "unreachable", detail };
    if (this.statuses.some((s) => s >= 400)) return { status: "missing", detail };
    return { status: "invalid", detail };
  }
}

export type OpenResult =
  | { readonly pub: RemotePublication; readonly tracker: FetchTracker }
  | { readonly failure: LocationFailure };

/**
 * Open one descriptor for the requested ID (SCI §6.1 via the library). A
 * definitive manifest failure for bytes matching the ID throws
 * PublicationRejected; source problems become a LocationFailure.
 */
export async function openOne(
  descriptor: string,
  id: string,
  fetch: FetchLike,
  signal?: AbortSignal,
): Promise<OpenResult> {
  const tracker = new FetchTracker(fetch);
  try {
    const pub = await openPublication([descriptor], id, {
      fetch: tracker.fetch,
      budget: VERIFICATION_BUDGET,
      ...(signal ? { signal } : {}),
    });
    return { pub, tracker };
  } catch (error) {
    const issue = toIssue(error);
    if (issue.outcome !== "incomplete") throw new PublicationRejected(issue);
    return { failure: tracker.classify(issue) };
  }
}

/** Complete SCI §6.4 for an opened source. */
export async function completeCheck(
  pub: RemotePublication,
  tracker: FetchTracker,
): Promise<
  { ok: true; bundle: Awaited<ReturnType<RemotePublication["verifyComplete"]>> } | {
    ok: false;
    failure: LocationFailure;
  }
> {
  try {
    return { ok: true, bundle: await pub.verifyComplete({ retain: () => false }) };
  } catch (error) {
    const issue = toIssue(error);
    if (issue.outcome === "unsupported") throw new PublicationRejected(issue);
    return { ok: false, failure: tracker.classify(issue) };
  }
}

// ---------------------------------------------------------------------------------------------
// Key association claims (SCI §5.2, §6.6)

export type ClaimCheck =
  | { readonly kind: "verified"; readonly claim: Uint8Array; readonly signature: Uint8Array }
  | { readonly kind: "missing" | "invalid" | "unavailable"; readonly detail: string };

const CLAIM_MAX_BYTES = 16 * 1024;

type Got = { status: number; body: Uint8Array } | { error: "redirect" | "blocked" | "network" | "too_large" };

const MAX_SAME_SITE_REDIRECTS = 5;

/**
 * Whether a domain-claim redirect stays under the domain owner's control:
 * HTTPS on the default port, a host equal to the domain or its `www.`
 * subdomain, no credentials, and the same path with no query. This admits
 * apex <-> www hosting only; other subdomains, other hosts, and other paths
 * are refused.
 */
export function isSameSiteClaimRedirect(from: URL, to: URL, domain: string): boolean {
  const host = to.hostname.toLowerCase();
  return to.protocol === "https:" && to.port === "" && to.username === "" && to.password === "" &&
    (host === domain || host === `www.${domain}`) && to.pathname === from.pathname && to.search === "";
}

async function getBytes(
  fetch: FetchLike,
  url: string,
  maxBytes: number,
  redirect: RequestRedirect | { readonly sameSite: string },
  signal?: AbortSignal,
  method: "GET" | "HEAD" = "GET",
): Promise<Got> {
  const sameSite = typeof redirect === "object" ? redirect.sameSite.toLowerCase() : null;
  let res: Response;
  let current = new URL(url);
  for (let hop = 0;; hop++) {
    try {
      res = await fetch(current.toString(), {
        method,
        redirect: sameSite === null ? (redirect as RequestRedirect) : "manual",
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (error instanceof FetchGuardError) {
        if (error.kind === "redirect") return { error: "redirect" };
        if (error.kind !== "dns") return { error: "blocked" };
      }
      return { error: "network" };
    }
    const location = res.headers.get("location");
    if (sameSite === null || res.status < 300 || res.status > 399 || res.status === 304 || location === null) break;
    await res.body?.cancel().catch(() => undefined);
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      return { error: "redirect" };
    }
    if (hop >= MAX_SAME_SITE_REDIRECTS || !isSameSiteClaimRedirect(current, next, sameSite)) {
      return { error: "redirect" };
    }
    current = next;
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => undefined);
    return { status: res.status, body: new Uint8Array(0) };
  }
  try {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > maxBytes) return { error: "too_large" };
    return { status: 200, body: buf };
  } catch {
    return { error: "network" };
  }
}

function isTransient(status: number): boolean {
  return status >= 500 || status === 429 || status === 408;
}

/** The claim is gone or broken. Expiry alone is not a failure: lapsed claims still cover earlier work. */
export function claimGone(r: ClaimCheck): boolean {
  return r.kind === "missing" || (r.kind === "invalid" && r.detail !== "claim.expired");
}

/** Confirm that a provider still assigns this claim repository to the asserted account.
 * File endpoints may resolve aliases after a repository transfer or a change of case.
 * Check the repository only after checking the signed bytes, including claims that have since expired.
 */
async function checkProviderRepository(
  account: Account,
  claimUrl: string,
  fetch: FetchLike,
  signal?: AbortSignal,
): Promise<"owned" | "missing" | "unavailable"> {
  const github = account.type === "github";
  const repo = github ? new URL(claimUrl).pathname.split("/")[2] : "README";
  const expected = `${account.id}/${repo}`;
  // GitHub redirects the public repository page on a rename/transfer. HEAD checks
  // that location directly, outside the authenticated/unauthenticated REST quotas.
  const result = github
    ? await getBytes(fetch, `https://github.com/${expected}`, 0, "manual", signal, "HEAD")
    : await getBytes(fetch, `https://huggingface.co/api/spaces/${expected}?expand=author`, 16 * 1024, "manual", signal);
  if ("error" in result) return "unavailable";
  if (result.status === 404 || result.status === 410 || (result.status >= 300 && result.status < 400)) return "missing";
  if (result.status !== 200) return "unavailable";
  if (github) return "owned";
  try {
    const metadata = JSON.parse(new TextDecoder().decode(result.body));
    const name = metadata.id;
    if (typeof name !== "string") return "unavailable";
    return name === expected ? "owned" : "missing";
  } catch {
    return "unavailable";
  }
}

/**
 * Retrieve and verify a key claim from the account's hosting location.
 * Domain claims follow only apex <-> www redirects (DESIGN "Qualifying
 * associations"). GitHub raw files must resolve directly. Hugging Face may
 * redirect resolve URLs to its content delivery service.
 */
export async function checkClaim(
  account: Account,
  x: string,
  deps: Pick<Deps, "fetch" | "now">,
  signal?: AbortSignal,
  at?: Date,
): Promise<ClaimCheck> {
  try {
    checkAccountMethod(account);
  } catch (error) {
    return { kind: "invalid", detail: toIssue(error).code };
  }
  // HF resolve URLs normally redirect to provider-managed content delivery.
  const redirect = account.type === "huggingface"
    ? "follow"
    : account.type === "domain" && !isChatGPTSitesDomain(account.id)
    ? { sameSite: account.id }
    : "manual";
  const transient = (status: number) => isTransient(status) || (account.type !== "domain" && status === 403);
  let unavailableDetail: string | undefined;
  let invalidDetail: string | undefined;
  let expired = false;
  let lastDetail = "claim.not_found";
  for (const loc of claimLocations(account, x)) {
    const json = await getBytes(deps.fetch, loc.json, CLAIM_MAX_BYTES, redirect, signal);
    if ("error" in json) {
      lastDetail = `claim.${json.error}`;
      if (json.error === "network") unavailableDetail = lastDetail;
      continue;
    }
    if (json.status !== 200) {
      lastDetail = `claim.http_${json.status}`;
      if (transient(json.status)) unavailableDetail = lastDetail;
      continue;
    }
    const sig = await getBytes(deps.fetch, loc.sig, 64, redirect, signal);
    if ("error" in sig || sig.status !== 200) {
      if (("error" in sig && sig.error === "network") || ("status" in sig && transient(sig.status))) {
        unavailableDetail = "claim.signature_unavailable";
      }
      lastDetail = "claim.signature_not_found";
      continue;
    }
    let locationExpired = false;
    try {
      verifyClaim(json.body, sig.body, {
        expectedPublicKeyX: x,
        requestedAccount: account,
        now: at ?? deps.now(),
        knownRevocation: false, // the database refuses claims of revoked keys
        retrievedFromAccountLocation: true,
      });
    } catch (error) {
      const issue = toIssue(error);
      if (issue.outcome === "incomplete") {
        unavailableDetail = issue.code;
        continue;
      }
      if (issue.code !== "claim.expired") {
        invalidDetail = issue.code;
        continue;
      }
      locationExpired = true;
    }
    if (account.type !== "domain") {
      const ownership = await checkProviderRepository(account, loc.json, deps.fetch, signal);
      if (ownership !== "owned") {
        lastDetail = `claim.repository_${ownership}`;
        if (ownership === "unavailable") unavailableDetail = lastDetail;
        continue;
      }
    }
    if (!locationExpired) return { kind: "verified", claim: json.body, signature: sig.body };
    expired = true;
  }
  // Either GitHub repository can establish the claim. A temporary outage at
  // one location prevents a definitive negative verdict across both.
  if (unavailableDetail) return { kind: "unavailable", detail: unavailableDetail };
  if (expired) return { kind: "invalid", detail: "claim.expired" };
  if (invalidDetail) return { kind: "invalid", detail: invalidDetail };
  return { kind: "missing", detail: lastDetail };
}
