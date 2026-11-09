/**
 * Per-descriptor publication retrieval with failure classification, and key
 * association (claim) retrieval under SCI protocol 6.6.
 */
import type { Deps } from "./config.ts";
import { FetchGuardError, type FetchLike } from "./fetch_guard.ts";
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
  readonly statuses: number[] = [];
  readonly fetch: FetchLike;

  constructor(inner: FetchLike) {
    this.fetch = async (input, init) => {
      try {
        const res = await inner(input, init);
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

async function getBytes(
  fetch: FetchLike,
  url: string,
  maxBytes: number,
  redirect: RequestRedirect,
  signal?: AbortSignal,
): Promise<Got> {
  let res: Response;
  try {
    res = await fetch(url, { redirect, ...(signal ? { signal } : {}) });
  } catch (error) {
    if (error instanceof FetchGuardError) {
      if (error.kind === "redirect") return { error: "redirect" };
      if (error.kind !== "dns") return { error: "blocked" };
    }
    return { error: "network" };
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

/**
 * Retrieve and verify a key claim from the account's hosting location.
 * Domain claims refuse redirects (DESIGN "Qualifying associations"); other
 * methods follow guarded redirects. Hints never cause a request error.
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
  const redirect: RequestRedirect = account.type === "domain" ? "error" : "follow";
  let unavailable = false;
  let lastDetail = "claim.not_found";
  for (const loc of claimLocations(account, x)) {
    const json = await getBytes(deps.fetch, loc.json, CLAIM_MAX_BYTES, redirect, signal);
    if ("error" in json) {
      if (json.error === "network") unavailable = true;
      lastDetail = `claim.${json.error}`;
      continue;
    }
    if (json.status !== 200) {
      if (isTransient(json.status)) unavailable = true;
      lastDetail = `claim.http_${json.status}`;
      continue;
    }
    const sig = await getBytes(deps.fetch, loc.sig, 64, redirect, signal);
    if ("error" in sig || sig.status !== 200) {
      if (("error" in sig && sig.error === "network") || ("status" in sig && isTransient(sig.status))) {
        unavailable = true;
      }
      lastDetail = "claim.signature_not_found";
      continue;
    }
    try {
      verifyClaim(json.body, sig.body, {
        expectedPublicKeyX: x,
        requestedAccount: account,
        now: at ?? deps.now(),
        knownRevocation: false, // the database refuses claims of revoked keys
        retrievedFromAccountLocation: true,
      });
      return { kind: "verified", claim: json.body, signature: sig.body };
    } catch (error) {
      const issue = toIssue(error);
      if (issue.outcome === "incomplete") return { kind: "unavailable", detail: issue.code };
      return { kind: "invalid", detail: issue.code };
    }
  }
  return unavailable ? { kind: "unavailable", detail: lastDetail } : { kind: "missing", detail: lastDetail };
}
