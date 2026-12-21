/** Account types eligible for catalog admission and voting after SCI claim verification. */
import { registrableDomain } from "./psl.ts";
import type { Account } from "./sci.ts";

export function isQualifyingAccount(account: Account): boolean {
  if (account.type === "github" || account.type === "huggingface") return true;
  return account.type === "domain" && registrableDomain(account.id) === account.id;
}

/** The personal Sites hostname is a publication-only association. */
export function isChatGPTSitesDomain(domain: string): boolean {
  return /^sci\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.chatgpt\.site$/.test(domain);
}

export function chatGPTSiteArchiveHost(descriptor: string): string | null {
  // Match the raw HTTPS authority, as record_submission does, to exclude non-default ports.
  const host = /^https:\/\/([a-z0-9.-]+)(?::443)?(?:\/|$)/i.exec(descriptor)?.[1]?.toLowerCase();
  return host && isChatGPTSitesDomain(host) ? host : null;
}

export function isQualifyingPublicationAccount(account: Account, verifiedArchiveHosts: ReadonlySet<string>): boolean {
  return isQualifyingAccount(account) ||
    (account.type === "domain" && isChatGPTSitesDomain(account.id) && verifiedArchiveHosts.has(account.id));
}

export function accountKey(account: Account): string {
  return `${account.type}:${account.id}`;
}
