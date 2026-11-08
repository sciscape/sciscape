/**
 * Registrable-domain computation over the vendored ICANN section of the Public
 * Suffix List (https://github.com/publicsuffix/list/wiki/Format). The PRIVATE
 * section is not vendored, so suffixes such as `github.io` are not public
 * suffixes here (DESIGN.md "Qualifying associations").
 */
import { PSL_ICANN_TEXT } from "./psl/icann.ts";

export interface SuffixRules {
  readonly normal: ReadonlySet<string>;
  /** Base of `*.<base>` rules. */
  readonly wildcard: ReadonlySet<string>;
  /** Rule text of `!<rule>` exceptions. */
  readonly exception: ReadonlySet<string>;
}

function toALabels(name: string): string | null {
  try {
    const host = new URL(`http://${name}/`).hostname;
    return host.length > 0 ? host : null;
  } catch {
    return null;
  }
}

/** Parse PSL text. Only the first whitespace-delimited token of each line counts; `//` lines are comments. */
export function parseSuffixList(text: string): SuffixRules {
  const normal = new Set<string>();
  const wildcard = new Set<string>();
  const exception = new Set<string>();
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim().split(/\s/)[0] ?? "";
    if (line === "" || line.startsWith("//")) continue;
    if (line.startsWith("!")) {
      const a = toALabels(line.slice(1));
      if (a) exception.add(a);
    } else if (line.startsWith("*.")) {
      const a = toALabels(line.slice(2));
      if (a) wildcard.add(a);
    } else if (!line.includes("*")) {
      const a = toALabels(line);
      if (a) normal.add(a);
    }
  }
  return { normal, wildcard, exception };
}

let icannRules: SuffixRules | undefined;

export function icannSuffixRules(): SuffixRules {
  icannRules ??= parseSuffixList(PSL_ICANN_TEXT);
  return icannRules;
}

/** Number of labels in the public suffix of `domain` (lowercase A-labels). */
export function publicSuffixLength(labels: readonly string[], rules: SuffixRules): number {
  const n = labels.length;
  for (let i = 0; i < n; i++) {
    if (rules.exception.has(labels.slice(i).join("."))) return n - i - 1;
  }
  let best = 1; // default rule "*"
  for (let i = 0; i < n; i++) {
    const s = labels.slice(i).join(".");
    if (rules.normal.has(s)) best = Math.max(best, n - i);
    if (i >= 1 && rules.wildcard.has(s)) best = Math.max(best, n - i + 1);
  }
  return best;
}

/**
 * The registrable domain (one label above the public suffix), or null when
 * `domain` is itself a public suffix or not a host name.
 */
export function registrableDomain(domain: string, rules: SuffixRules = icannSuffixRules()): string | null {
  if (domain === "" || domain.endsWith(".") || domain !== domain.toLowerCase()) return null;
  const labels = domain.split(".");
  if (labels.some((l) => l === "")) return null;
  const suffix = publicSuffixLength(labels, rules);
  if (labels.length <= suffix) return null;
  return labels.slice(labels.length - suffix - 1).join(".");
}
