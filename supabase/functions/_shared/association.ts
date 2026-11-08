/**
 * Qualifying associations (DESIGN.md "Qualifying associations"): a verified
 * claim qualifies when `account.type` is `domain` and `account.id` equals its
 * registrable domain under the ICANN section of the Public Suffix List.
 */
import { registrableDomain } from "./psl.ts";
import type { Account } from "./sci.ts";

export function isQualifyingAccount(account: Account): boolean {
  return account.type === "domain" && registrableDomain(account.id) === account.id;
}

export function accountKey(account: Account): string {
  return `${account.type}:${account.id}`;
}
