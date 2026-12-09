/**
 * Runtime configuration and handler dependencies. Production values come from
 * Edge Function secrets; tests construct `Deps` directly.
 */
import { type Db, productionDb, SettingsCache } from "./db.ts";
import { createGuardedFetch, type FetchLike } from "./fetch_guard.ts";
import { defaultLogger, type Logger } from "./http.ts";
import { LIMITS } from "./policy.ts";
import type { RevocationPolicy } from "./sci.ts";
import { FREETSA_CA_PEM } from "./tsa/freetsa_cacert.ts";
import { OPEN_TSA_INTERMEDIATE_PEM, OPEN_TSA_ROOT_PEM } from "./tsa/open_tsa.ts";

export interface TimestampTrust {
  /** PEM certificates, one per entry. */
  readonly trustAnchors: readonly string[];
  readonly intermediates: readonly string[];
  readonly crls: readonly string[];
  readonly revocationPolicy: RevocationPolicy;
  /** Verification clock (tests pin it to the corpus time). */
  readonly verificationTime?: () => Date;
}

export interface Config {
  readonly gatewaySecret?: string;
  readonly cronSecret?: string;
  /** Origin for `publication_url`, without trailing slash. */
  readonly publicBaseUrl: string;
  readonly timestampTrust: TimestampTrust;
  /** Overrides `settings.timestamp_authority.url` (tests). */
  readonly tsaUrl?: string;
}

export interface Deps {
  readonly db: Db;
  readonly settings: SettingsCache;
  /** Guarded fetch for publication, descriptor, and claim retrieval and TSA requests. */
  readonly fetch: FetchLike;
  readonly config: Config;
  readonly log: Logger;
  readonly now: () => Date;
}

/** Split concatenated PEM text into one string per block. */
export function splitPem(text: string | undefined): string[] {
  if (!text) return [];
  return text.match(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g) ?? [];
}

const POLICIES: readonly RevocationPolicy[] = ["require_current_crl", "crl_if_available", "none"];

export function loadConfig(env: { get(key: string): string | undefined } = Deno.env): Config {
  const anchors = splitPem(env.get("SCISCAPE_TIMESTAMP_TRUST_ANCHORS"));
  const intermediates = splitPem(env.get("SCISCAPE_TIMESTAMP_INTERMEDIATES"));
  const policy = env.get("SCISCAPE_TIMESTAMP_REVOCATION_POLICY") as RevocationPolicy | undefined;
  return {
    gatewaySecret: env.get("SCISCAPE_GATEWAY_SECRET") || undefined,
    cronSecret: env.get("SCISCAPE_CRON_SECRET") || undefined,
    publicBaseUrl: (env.get("SCISCAPE_PUBLIC_URL") || "https://sciscape.io").replace(/\/+$/, ""),
    timestampTrust: {
      trustAnchors: anchors.length ? anchors : [FREETSA_CA_PEM, OPEN_TSA_ROOT_PEM],
      intermediates: anchors.length ? intermediates : [...intermediates, OPEN_TSA_INTERMEDIATE_PEM],
      crls: splitPem(env.get("SCISCAPE_TIMESTAMP_CRLS")),
      revocationPolicy: policy && POLICIES.includes(policy) ? policy : "crl_if_available",
    },
  };
}

let deps: Deps | undefined;

export function productionDeps(): Deps {
  if (!deps) {
    const db = productionDb();
    deps = {
      db,
      settings: new SettingsCache(db),
      fetch: createGuardedFetch({ timeoutMs: LIMITS.outboundRequestTimeoutMs }),
      config: loadConfig(),
      log: defaultLogger,
      now: () => new Date(),
    };
  }
  return deps;
}
