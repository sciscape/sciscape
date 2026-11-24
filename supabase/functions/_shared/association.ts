/** Account types eligible for catalog admission and voting after SCI claim verification. */
import { registrableDomain } from "./psl.ts";
import type { Account } from "./sci.ts";

export function isQualifyingAccount(account: Account): boolean {
  if (account.type === "github" || account.type === "huggingface") return true;
  return account.type === "domain" && registrableDomain(account.id) === account.id;
}

export function accountKey(account: Account): string {
  return `${account.type}:${account.id}`;
}
