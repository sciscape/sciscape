/**
 * POST /api/submit/publication (DESIGN.md "Publication submission and lookup",
 * SCI protocol §8.1.4). Steps:
 *
 * 1. Gateway auth, rate limit (before any verification), request blocks.
 * 2. Per-publication verification lock (429 + Retry-After when busy).
 * 3. Retrieve and verify the manifest and signature; check the signer's blocks.
 * 4. Complete SCI §6.4 for each new descriptor; reuse earlier successful checks.
 * 5. Verify the account hint and stale reusable associations (§6.6).
 * 6-7. `record_submission` locks key and publication state, rechecks blocks,
 *      revocation, claim expiry, and admission, and registers locations.
 *
 * Only the manifest, signature, sci.json, and verified timestamp proof bytes
 * leave this module (to the database). Publication contents are never logged.
 */
import { type PublicationProof, readArchiveProof } from "../_shared/archive-timestamp.ts";
import { accountKey, chatGPTSiteArchiveHost, isQualifyingPublicationAccount } from "../_shared/association.ts";
import type { Deps } from "../_shared/config.ts";
import { isRefusal, refusalError, sqlArg } from "../_shared/db.ts";
import { checkBlocks, gatewayRequest, settingRateLimit, takeRateLimit } from "../_shared/guards.ts";
import { ApiError, jsonResponse, readBody, requireJsonContentType, serveJson } from "../_shared/http.ts";
import {
  BUCKETS,
  CLAIM_RECHECK_AFTER_MS,
  DEFAULT_SUBMIT_INTERVAL_MS,
  LIMITS,
  POLICY_VERSION,
} from "../_shared/policy.ts";
import {
  checkClaim,
  claimGone,
  completeCheck,
  type FetchTracker,
  type LocationFailure,
  type LocationStatus,
  openOne,
  PublicationRejected,
} from "../_shared/retrieval.ts";
import { checkVerificationSignal, releaseVerificationLease, verificationLease } from "../_shared/verification-lease.ts";
import {
  type Account,
  evaluateBaseline,
  fromHex,
  isDisplayCandidate,
  type Manifest,
  type Metadata,
  parseSubmissionRequest,
  type RemotePublication,
  sha256,
  type SubmissionRequest,
  toIssue,
  zipSizeOf,
} from "../_shared/sci.ts";

const DESCRIPTOR_URL = /^https:\/\/[^/?#@\s]+(\/[^\s]*)?$/;
const MAX_ACCOUNT_CHECKS = 10;
const ACCOUNT_CHECK_CONCURRENCY = 4;
const DESCRIPTOR_CHECK_CONCURRENCY = 3;

async function runBounded<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const run = async (): Promise<void> => {
    while (index < items.length) {
      const current = index++;
      await worker(items[current]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => run()));
}

interface LocationEntry {
  descriptor: string;
  status: LocationStatus;
  checked_at?: string;
  reused?: boolean;
  detail?: string;
}

interface ReusableClaim {
  claim_id: number | string;
  account: Account;
  expires_at: string;
  checked_at: string;
}

interface SubmissionResult {
  ok: true;
  http_status: number;
  id: string;
  status: "accepted" | "locations_recorded";
  accepted_at: string | null;
  reason?: string;
  message?: string;
}

function iso(value: string | null | undefined): string | null {
  return value ? new Date(value).toISOString() : null;
}

function rejectedError(issue: { outcome: string; code: string; message: string }): ApiError {
  if (issue.outcome === "unsupported") {
    return new ApiError(422, "unsupported_schema", `Unsupported schema: ${issue.message}`);
  }
  return new ApiError(422, "invalid_publication", `Publication failed verification (${issue.code}): ${issue.message}`);
}

function notBaseline(unmet: readonly string[]): ApiError {
  return new ApiError(
    403,
    "not_baseline",
    `Only baseline publications are accepted (unmet: ${unmet.join(", ")})`,
    false,
    {
      reason: "not_baseline",
    },
  );
}

/** §2.1 classification from manifest sizes (before any payload is downloaded). */
function baselineFromManifest(manifest: Manifest, signatureLength: number, display: readonly string[]) {
  const f = manifest.files;
  return evaluateBaseline({
    zipBytes: zipSizeOf(manifest.bytes.length, signatureLength, f),
    fileCount: f.size,
    displayItems: display.length,
    manifestBytes: manifest.bytes.length,
    metadataBytes: f.get("sci.json")?.bytes ?? 0,
    readmeBytes: f.get("README.md")?.bytes ?? 0,
    licenseSha256: f.get("LICENSE")?.sha256,
    // Extension and size only. The PNG structure is checked by the complete bundle check.
    displayFilesOk: display.every((path) => isDisplayCandidate(path, f.get(path)?.bytes ?? 0)),
  });
}

function parseRequest(body: Uint8Array): SubmissionRequest {
  let request: SubmissionRequest;
  try {
    request = parseSubmissionRequest(body);
  } catch (error) {
    throw new ApiError(400, "malformed_request", `Invalid submission request: ${toIssue(error).message}`);
  }
  if (request.descriptors.length > LIMITS.descriptorsPerSubmission) {
    throw new ApiError(
      413,
      "request_too_large",
      `At most ${LIMITS.descriptorsPerSubmission} descriptors per submission`,
    );
  }
  for (const d of request.descriptors) {
    if (!DESCRIPTOR_URL.test(d) || d.length > 2048) {
      throw new ApiError(
        400,
        "malformed_request",
        "Descriptors must be absolute HTTPS URLs of at most 2048 characters",
      );
    }
  }
  return request;
}

/** Without bytes to record: persist failures of registered locations, then refuse. */
async function failWithoutRecord(
  deps: Deps,
  id: string,
  failures: LocationEntry[],
  signal: AbortSignal,
  token?: string,
): Promise<never> {
  checkVerificationSignal(signal);
  for (const f of failures) {
    if (f.status === "ok") continue;
    checkVerificationSignal(signal);
    // Returns 404 for descriptors that were never registered; nothing to update.
    const result = await deps.db.call(token ? "record_verification_location_check" : "record_location_check", [
      ...(token ? [sqlArg.uuid(token)] : []),
      sqlArg.text(id),
      sqlArg.text(f.descriptor),
      sqlArg.text(f.status),
      sqlArg.text(f.detail ?? null),
      sqlArg.timestamptz(f.checked_at ?? deps.now()),
    ]);
    if (isRefusal(result) && result.error.code === "verification_lock_lost") throw refusalError(result);
  }
  if (failures.some((f) => f.status === "unreachable")) {
    throw new ApiError(503, "source_unavailable", "No submitted location could be retrieved", true);
  }
  throw new ApiError(422, "no_verified_location", "No submitted location passed verification");
}

async function verifyAccounts(
  deps: Deps,
  x: string,
  hint: Account | undefined,
  signal: AbortSignal,
  loadProof: () => Promise<PublicationProof | null>,
  verifiedArchiveHosts: ReadonlySet<string>,
): Promise<{ claimIds: string[]; qualifyingIds: string[]; providerUnavailable: boolean }> {
  const now = deps.now();
  const reusable = (await deps.db.call<ReusableClaim[]>("reusable_account_claims", [sqlArg.text(x)])) ?? [];
  const current: { id: string; account: Account }[] = [];
  const stale = new Map<string, Account>();
  const freshAccounts = new Set<string>();
  for (const c of reusable) {
    const key = accountKey(c.account);
    // Cached Site claims may predate the policy that requires both files to respond directly.
    const needsSiteCheck = c.account.type === "domain" && verifiedArchiveHosts.has(c.account.id);
    if (!needsSiteCheck && now.getTime() - new Date(c.checked_at).getTime() < CLAIM_RECHECK_AFTER_MS) {
      current.push({ id: String(c.claim_id), account: c.account });
      freshAccounts.add(key);
    } else {
      stale.set(key, c.account);
    }
  }
  const toCheck = new Map<string, Account>();
  if (hint && !freshAccounts.has(accountKey(hint))) {
    toCheck.set(accountKey(hint), hint);
  }

  for (const [key, account] of stale) if (!freshAccounts.has(key)) toCheck.set(key, account);
  let providerUnavailable = false;
  const accountsToCheck = [...toCheck.values()].slice(0, MAX_ACCOUNT_CHECKS);
  await runBounded(accountsToCheck, ACCOUNT_CHECK_CONCURRENCY, async (account) => {
    let r = await checkClaim(account, x, deps, signal);
    let provenAt: Date | null = null;
    // An expired claim still covers a publication timestamped before expiry.
    if (r.kind === "invalid" && r.detail === "claim.expired") {
      const candidate = await loadProof();
      const atProof = candidate && (await checkClaim(account, x, deps, signal, candidate.at));
      if (account.type !== "domain" && atProof?.kind === "unavailable") providerUnavailable = true;
      if (atProof?.kind === "verified") {
        r = atProof;
        provenAt = candidate!.at;
      }
    }
    if (r.kind === "verified") {
      const rec = await deps.db.call<{ ok: boolean; claim_id: number | string; account: Account }>(
        account.type === "domain" ? "record_account_claim" : "record_provider_claim",
        [
          sqlArg.bytea(r.claim),
          sqlArg.bytea(r.signature),
          sqlArg.timestamptz(deps.now()),
          sqlArg.timestamptz(provenAt),
        ],
      );
      if (isRefusal(rec)) {
        // A blocked account refuses the request; expiry or revocation only means no association.
        if (rec.reason === "account_blocked") throw refusalError(rec);
        return;
      }
      current.push({ id: String(rec.claim_id), account: rec.account });
    } else if (r.kind === "unavailable" && account.type !== "domain") {
      providerUnavailable = true;
    } else if (claimGone(r)) {
      await deps.db.call("record_account_check_failure", [
        sqlArg.text(x),
        sqlArg.text(account.type),
        sqlArg.text(account.id),
        sqlArg.timestamptz(deps.now()),
      ]);
    }
    deps.log.info("association_check", { result: r.kind, account_type: account.type });
  });

  const ids = new Map<string, Account>();
  for (const c of current) ids.set(c.id, c.account);
  const claimIds = [...ids.keys()];
  const qualifyingIds = claimIds.filter((id) => isQualifyingPublicationAccount(ids.get(id)!, verifiedArchiveHosts));
  return { claimIds, qualifyingIds, providerUnavailable };
}

async function verifyAndRecord(
  deps: Deps,
  ip: string,
  request: SubmissionRequest,
  allowed: readonly string[],
  lockToken: string,
  signal: AbortSignal,
  fencedFailures: boolean,
): Promise<Response> {
  const id = request.id;
  const results = new Map<string, LocationEntry>();
  const reusable = new Set(
    await deps.db.call<string[]>("reusable_locations", [
      sqlArg.text(id),
      sqlArg.textArray(allowed),
    ]),
  );
  const fail = (d: string, f: LocationFailure): void => {
    results.set(d, { descriptor: d, status: f.status, detail: f.detail, checked_at: deps.now().toISOString() });
  };

  // Step 3: manifest and signature from the first source that serves them.
  let first: { pub: RemotePublication; tracker: FetchTracker } | undefined;
  for (const d of allowed) {
    const r = await openOne(d, id, deps.fetch, signal);
    if ("pub" in r) {
      first = r;
      break;
    }
    fail(d, r.failure);
  }
  if (!first) {
    return await failWithoutRecord(deps, id, [...results.values()], signal, fencedFailures ? lockToken : undefined);
  }
  const manifest = first.pub.manifest;
  const signature = first.pub.signature;
  const x = manifest.publicKey.x;
  await checkBlocks(deps, { keyX: x });
  const early = baselineFromManifest(manifest, signature.length, []);
  if (!early.baseline) throw notBaseline(early.unmet);

  // Step 4: SCI §6.4 per new descriptor (bounded concurrency across mirrors).
  let meta: { bytes: Uint8Array; metadata: Metadata } | undefined;
  const descriptorsToCheck: string[] = [];
  const verifiedArchiveHosts = new Set<string>();
  for (const d of allowed) {
    if (results.has(d)) continue;
    // An earlier check may have followed a redirect. Reverify potential Site admission evidence.
    if (reusable.has(d) && !chatGPTSiteArchiveHost(d)) {
      results.set(d, { descriptor: d, status: "ok", reused: true });
      continue;
    }
    descriptorsToCheck.push(d);
  }
  await runBounded(descriptorsToCheck, DESCRIPTOR_CHECK_CONCURRENCY, async (d) => {
    const opened = d === first.pub.descriptorUrl ? first : await openOne(d, id, deps.fetch, signal);
    if ("failure" in opened) {
      fail(d, opened.failure);
      return;
    }
    const c = await completeCheck(opened.pub, opened.tracker);
    if (!c.ok) {
      fail(d, c.failure);
      return;
    }
    if (!c.bundle.baseline.baseline) throw notBaseline(c.bundle.baseline.unmet);
    meta ??= { bytes: c.bundle.metadataBytes, metadata: c.bundle.metadata };
    results.set(d, { descriptor: d, status: "ok", checked_at: deps.now().toISOString() });
    const host = chatGPTSiteArchiveHost(d);
    if (host && opened.tracker.directDescriptor) verifiedArchiveHosts.add(host);
  });

  // Only reused (or no) locations passed: read sci.json, README.md, LICENSE (§6.3).
  if (!meta) {
    try {
      const view = await first.pub.readMetadata();
      meta = { bytes: view.metadataBytes, metadata: view.metadata };
    } catch (error) {
      const issue = toIssue(error);
      if (issue.outcome !== "incomplete") throw rejectedError(issue);
      return await failWithoutRecord(deps, id, [...results.values()], signal, fencedFailures ? lockToken : undefined);
    }
    const b = baselineFromManifest(manifest, signature.length, (meta.metadata.display ?? []).map((d) => d.path));
    if (!b.baseline) throw notBaseline(b.unmet);
  }

  const keys = (meta.metadata.citations ?? []).map((c) => c.targetKey);

  // Step 5: associations.
  let proofLoad: Promise<PublicationProof | null> | undefined;
  const loadProof = () => {
    proofLoad ??= readArchiveProof(deps, first.pub, signature, signal);
    return proofLoad;
  };
  const { claimIds, qualifyingIds, providerUnavailable } = await verifyAccounts(
    deps,
    x,
    request.account,
    signal,
    loadProof,
    verifiedArchiveHosts,
  );
  // Discover optional proofs even when the author's claim is current or reused.
  // The same verified result also supplies evidence for an expired claim.
  const proof = await loadProof();

  // Steps 6-7.
  checkVerificationSignal(signal);
  const r = await deps.db.call<SubmissionResult>("record_submission", [
    sqlArg.uuid(lockToken),
    sqlArg.text(id),
    sqlArg.bytea(manifest.bytes),
    sqlArg.bytea(signature),
    sqlArg.bytea(meta.bytes),
    sqlArg.text(POLICY_VERSION),
    sqlArg.jsonb(allowed.map((d) => results.get(d)!)),
    sqlArg.bigintArray(claimIds),
    sqlArg.bigintArray(qualifyingIds),
    sqlArg.textArray(keys),
    sqlArg.inet(ip),
    sqlArg.jsonb(proof?.record ?? null),
  ]);
  if (isRefusal(r)) throw refusalError(r);
  // New admissions commit the proof atomically above. Existing publications
  // return early from record_submission; a repeat can discover a later sidecar.
  if (r.status === "accepted" && r.http_status === 200 && proof) {
    try {
      await deps.db.call("record_timestamp_proof", [
        sqlArg.bytea(sha256(signature)),
        sqlArg.bytea(fromHex(proof.record.proof)),
        sqlArg.timestamptz(proof.at),
        sqlArg.text(proof.record.tsa),
        sqlArg.text("submission"),
        sqlArg.jsonb(proof.record.trust_result),
      ]);
    } catch {
      // Admission already committed. A later submission may retry retention.
      deps.log.error("archive_timestamp_retention_failed", { id });
    }
  }
  deps.log.info("submission_recorded", { status: r.status, http_status: r.http_status, reason: r.reason ?? null });
  const body: Record<string, unknown> = {
    id,
    status: r.status,
    publication_url: `${deps.config.publicBaseUrl}/p/${id}`,
    accepted_at: iso(r.accepted_at),
  };
  if (r.status !== "accepted") {
    if (r.reason) body.reason = r.reason;
    if (r.reason === "no_qualifying_association" && providerUnavailable) {
      body.message =
        "Locations registered. The account provider was unavailable. Retry the same submission to verify catalog eligibility.";
    } else if (r.message) body.message = r.message;
  }
  return jsonResponse(r.http_status, body);
}

export async function handleSubmission(req: Request, deps: Deps): Promise<Response> {
  const ip = await gatewayRequest(req, deps);
  requireJsonContentType(req);
  const request = parseRequest(await readBody(req, LIMITS.submissionBodyBytes));

  const rl = await settingRateLimit(deps, "submissions", DEFAULT_SUBMIT_INTERVAL_MS);
  await takeRateLimit(deps, BUCKETS.submit(ip), rl.intervalMs, rl.burst);
  const allowed = await checkBlocks(deps, {
    id: request.id,
    ip,
    descriptors: request.descriptors,
    ...(request.account ? { account: request.account } : {}),
  });

  // Use one lease for a bounded attempt. Keep short renewable leases available
  // to operators and older releases during a rolling deployment.
  const settings = await deps.settings.get<{ verification_lease_seconds?: number }>("submissions");
  const configured = settings?.verification_lease_seconds;
  const ttl = typeof configured === "number" && Number.isInteger(configured) && configured >= 1 && configured <= 900
    ? configured
    : null;
  const acquiredAt = performance.now();
  const lock = await deps.db.call<
    { acquired: true; owner_token: string; ttl_seconds?: number } | { acquired: false; retry_after_seconds: number }
  >("acquire_verification_lock", [sqlArg.text(request.id), sqlArg.integer(ttl)]);
  if (!lock.acquired) {
    throw new ApiError(429, "verification_busy", "Another submission of this publication is being verified", true, {
      retryAfterSeconds: lock.retry_after_seconds,
    });
  }
  const lease = lock.ttl_seconds !== undefined
    ? verificationLease(deps.db, request.id, lock.owner_token, lock.ttl_seconds, acquiredAt, ttl !== null)
    : undefined;
  const signal = AbortSignal.any([...(lease ? [lease.signal] : []), AbortSignal.timeout(LIMITS.verificationTimeoutMs)]);
  try {
    checkVerificationSignal(signal);
    // A successful database save is authoritative: its transaction checked and
    // held the ownership fence, even if a queued renewal timed out meanwhile.
    return await verifyAndRecord(deps, ip, request, allowed, lock.owner_token, signal, lock.ttl_seconds !== undefined);
  } catch (error) {
    checkVerificationSignal(signal);
    if (error instanceof PublicationRejected) throw rejectedError(error.issue);
    throw error;
  } finally {
    lease?.stop();
    await releaseVerificationLease(deps.db, request.id, lock.owner_token);
  }
}

export function createHandler(getDeps: () => Deps): (req: Request) => Promise<Response> {
  return serveJson((req) => handleSubmission(req, getDeps()));
}
