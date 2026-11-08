/** `GET /api/policy`: Sciscape admission policy (SCI protocol §6.9). */
import { MAX_SUBMIT_BODY_BYTES } from '../supabase.ts';

export const POLICY_VERSION = '2026-11-07';
const PROTOCOL = 'https://github.com/azaho/sci-dev/blob/main/protocol/README.md';

export function policyDocument(origin: string): Record<string, unknown> {
  return {
    schema: 'sciscape-policy/0.1',
    policy_version: POLICY_VERSION,
    protocol: { version: '0.1', url: PROTOCOL },
    docs_url: `${origin}/api/docs`,
    admission: {
      accepted_publications: 'baseline',
      baseline_definition: `${PROTOCOL}#21-baseline-publications`,
      limits: 'SCI protocol §2.1 baseline limits; no smaller per-publication limits are imposed.',
      licenses: 'Baseline publications under the approved SCI baseline license (SCI protocol §2.1).',
      verification: [
        'Complete bundle checks (SCI protocol §6.4) for each new descriptor, using that descriptor’s routes and the requested ID.',
        'Account hints are verified under SCI protocol §6.6; verified associations already known for the signing key are reused.',
      ],
      catalog_admission: {
        requires: 'current_qualifying_association',
        qualifying_associations: [
          {
            rule: 'registrable_domain',
            account_type: 'domain',
            description:
              'account.id equals its registrable domain: one label above the public suffix, using only the ICANN section of the Public Suffix List (the PRIVATE section is ignored). Redirects during claim retrieval are rejected.',
            public_suffix_list: 'https://publicsuffix.org/list/public_suffix_list.dat',
          },
        ],
        without_qualifying_association: {
          status: 'locations_recorded',
          reason: 'no_qualifying_association',
          effect:
            'Verified locations are registered for ID lookup and reader access; the publication does not enter the searchable catalog. Resubmit after establishing a qualifying association.',
        },
        revoked_key: {
          status: 'locations_recorded',
          reason: 'revoked_key',
          effect: 'Revocation permits location registration but prevents new catalog admission (SCI protocol §5.3).',
        },
        evidence: 'Admission-time association evidence is retained; later claim expiry does not remove catalog entries.',
        accepted_at: 'Set once from the service clock at first catalog admission.',
      },
      authenticated_submitter_identity: false,
    },
    moderation: {
      targets: ['publication', 'key', 'account', 'domain_pattern', 'source', 'source_host', 'requester'],
      domain_pattern: '*.<domain> matches every subdomain depth, excluding <domain> itself.',
      effects: {
        publication_pages: 410,
        source_lookup: 'no descriptors',
        catalog: 'excluded from views, search, citation counts, rankings, totals, and sitemaps',
        revocation_lookup: 'not suppressed',
      },
      association_basis: 'Retained verified association history; unsigned hints never create associations or signer blocks.',
      notes: 'Blocks remain distinct from key revocation; claim expiry, removal, or revocation never clears a block.',
    },
    quotas: {
      publication_submissions: { per_client_ip: 1, per_seconds: 1, enforced: 'before verification' },
      reports: { per_client_ip: 1, per_seconds: 10 },
      verification: { concurrent_verifiers_per_publication: 1, lock_seconds: 180, busy_status: 429 },
      max_request_body_bytes: MAX_SUBMIT_BODY_BYTES,
      catalog: { max_rows_per_response: 1000, pagination: 'keyset; see docs' },
      client_ip_source: 'Cloudflare CF-Connecting-IP; caller-supplied forwarding headers are ignored.',
    },
    sources: {
      descriptor_schemes: ['https'],
      outbound_restrictions:
        'Private, loopback, link-local, and metadata-service destinations are refused, including after redirects and DNS rebinding. Service credentials are never sent to external hosts.',
      blocked_sources: 'Exact descriptor URLs and source hosts (including *.host patterns) may be blocked by operators.',
      source_loss:
        'Sources known to serve missing or invalid content are omitted from lookup; source loss does not remove catalog entries.',
      rechecks: 'Mirror-failure reports schedule a server recheck; a report alone never disables a location.',
    },
    timestamps: {
      acquisition: 'Durable job after catalog admission (SCI protocol §6.5); failures never block or reverse admission.',
      authority: {
        url: 'https://freetsa.org/tsr',
        ca_certificate_url: 'https://freetsa.org/files/cacert.pem',
        min_request_interval_ms: 1000,
        usage_policy: 'https://www.freetsa.org/freetsa.html',
      },
      trust_anchors: ['https://freetsa.org/files/cacert.pem'],
      verification: 'Every retained proof passes SCI protocol §6.8 under this trust policy.',
      max_proofs_per_signature: 4,
      retry: 'Exponential backoff from 30 s, capped at 6 h, up to 20 attempts.',
      submissions: `${origin}/api/submit/timestamp accepts proofs for admitted publications only.`,
    },
    retention: {
      stored:
        'ID, signer key, descriptors, check times, policy version, and status for every registered publication; manifest, signature, sci.json, admission claims, and timestamp proofs for catalog entries.',
      not_stored: 'Publication bundles, README copies, and other publication files.',
    },
  };
}
