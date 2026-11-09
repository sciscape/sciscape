/**
 * Network-enabled checks: Sciscape index lookups, catalog evidence, account associations
 * (retrieved from the account hosts), key revocation, and timestamp proofs.
 * Local ZIP input calls these only after an explicit user action.
 */
import {
  type Account,
  captureAsync,
  checkKeyAssociation,
  type FetchLike,
  fetchPublicationTimestamps,
  fetchRevocation,
  type IndexDescriptor,
  lookupPublicationSources,
  parseIndexDescriptor,
  type SciIssue,
  type TimestampFileResult,
  toIssue,
  verifyPublicationTimestamps,
} from '@sci/core';
import { FREETSA_CA_PEM } from './trust/freetsa.ts';

export const INDEX_PATH = '/.well-known/sci/index.json';

export async function loadIndex(fetchFn: FetchLike, origin: string): Promise<IndexDescriptor> {
  const response = await fetchFn(`${origin}${INDEX_PATH}`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Index descriptor unavailable (HTTP ${response.status})`);
  return parseIndexDescriptor(new Uint8Array(await response.arrayBuffer()));
}

export function lookupSources(index: IndexDescriptor, id: string, fetchFn: FetchLike): Promise<readonly string[]> {
  return lookupPublicationSources(index, id, { fetch: fetchFn });
}

export interface CatalogEvidence {
  readonly accepted_at: string | null;
  readonly admission_accounts: Account[];
  readonly current_accounts: Account[];
  readonly association_checked_at: string | null;
  readonly revoked: boolean;
}

function accounts(value: unknown): Account[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (a): a is Account => !!a && typeof a === 'object' && typeof (a as Account).type === 'string' && typeof (a as Account).id === 'string',
  );
}

/** Catalog data for a publication (null outside the catalog). Labelled as Sciscape's evidence. */
export async function loadCatalogEvidence(fetchFn: FetchLike, origin: string, id: string): Promise<CatalogEvidence | null> {
  const params = new URLSearchParams({
    id: `eq.${id}`,
    select: 'accepted_at,admission_accounts,current_accounts,association_checked_at,revoked',
    limit: '1',
  });
  const response = await fetchFn(`${origin}/api/catalog/publications?${params}`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Catalog unavailable (HTTP ${response.status})`);
  const rows = (await response.json()) as unknown;
  const row = Array.isArray(rows) ? (rows[0] as Record<string, unknown> | undefined) : undefined;
  if (!row) return null;
  return {
    accepted_at: typeof row.accepted_at === 'string' ? row.accepted_at : null,
    admission_accounts: accounts(row.admission_accounts),
    current_accounts: accounts(row.current_accounts),
    association_checked_at: typeof row.association_checked_at === 'string' ? row.association_checked_at : null,
    revoked: row.revoked === true,
  };
}

export type RevocationResult = { status: 'revoked' } | { status: 'none_known' } | { status: 'error'; issue: SciIssue };

export async function checkRevocation(index: IndexDescriptor, x: string, fetchFn: FetchLike): Promise<RevocationResult> {
  try {
    const result = await fetchRevocation(index, x, { fetch: fetchFn });
    return result ? { status: 'revoked' } : { status: 'none_known' };
  } catch (error) {
    return { status: 'error', issue: toIssue(error) };
  }
}

export type AssociationResult =
  | { account: Account; verified: true; expires: string; name?: string; note?: string }
  | { account: Account; verified: false; issue: SciIssue };

export async function checkAssociation(
  account: Account,
  x: string,
  fetchFn: FetchLike,
  knownRevocation: boolean,
): Promise<AssociationResult> {
  const result = await captureAsync(() => checkKeyAssociation(account, x, { fetch: fetchFn, knownRevocation }));
  if (result.outcome === 'valid')
    return {
      account,
      verified: true,
      expires: result.value.expires,
      ...(result.value.name ? { name: result.value.name } : {}),
      ...(result.value.note ? { note: result.value.note } : {}),
    };
  const issue = result.issues[0] ?? toIssue(new Error('Association check failed'));
  return { account, verified: false, issue };
}

export interface TimestampCheck {
  readonly source: 'index' | 'archive';
  readonly result: TimestampFileResult | null;
  readonly issue?: SciIssue;
}

/** Verify a timestamp file against the manifest signature under the published trust policy. */
export async function verifyTimestamps(
  manifestBytes: Uint8Array,
  signature: Uint8Array,
  file: Uint8Array,
  id: string,
): Promise<TimestampFileResult> {
  return verifyPublicationTimestamps(manifestBytes, signature, file, {
    trustAnchors: [FREETSA_CA_PEM],
    revocationPolicy: 'crl_if_available',
    expectedId: id,
  });
}

export async function indexTimestamps(index: IndexDescriptor, id: string, fetchFn: FetchLike): Promise<Uint8Array | null> {
  return fetchPublicationTimestamps(index, id, { fetch: fetchFn });
}
