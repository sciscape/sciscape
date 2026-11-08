import type { ObjectValue } from "@sci/protocol";
import { subjects } from "./subjects.js";
export const escape = (value: unknown): string =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
export function layout(
  title: string,
  body: string,
  canonical?: string,
  totals?: ObjectValue,
): string {
  const heading = totals
    ? `<span>${Number(totals.publications ?? 0).toLocaleString("en-US")} Publications</span><span id="citation-total"> · ${Number(totals.citations ?? 0).toLocaleString("en-US")} Citations</span>`
    : escape(title);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Sciscape</title><meta name="description" content="Discover signed research. Verify publications independently of their host.">${canonical ? `<link rel="canonical" href="${escape(canonical)}">` : ""}<link rel="stylesheet" href="/style.css"></head><body><a class="skip" href="#content">Skip to content</a><main><header><a class="brand" href="/">sciscape</a><h1 class="header-title">${heading}</h1><a class="github-link" href="https://github.com/azaho/sci-dev" aria-label="SCI on GitHub"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.86c-2.78.6-3.37-1.18-3.37-1.18-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.89 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.64-1.34-2.22-.25-4.56-1.11-4.56-4.94 0-1.09.39-1.99 1.03-2.69-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.03A9.6 9.6 0 0 1 12 6.82c.85 0 1.71.11 2.51.34 1.91-1.3 2.75-1.03 2.75-1.03.55 1.38.2 2.4.1 2.65.64.7 1.03 1.6 1.03 2.69 0 3.84-2.34 4.69-4.57 4.94.36.31.68.92.68 1.85v2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2Z"/></svg></a></header><div id="content">${body.replaceAll("<main", "<section").replaceAll("</main>", "</section>")}</div></main></body></html>`;
}
export function row(
  p: ObjectValue,
  countField = "citing_publications",
): string {
  return `<article class="pub"><div class="pub-heading"><a class="title" href="/p/${escape(p.id)}">${escape(p.title)}</a><span class="citation-count" aria-label="${escape(p[countField] ?? 0)} citing publications"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 12V5h4v4H4m6 3V5h4v4h-3" stroke="currentColor" stroke-width="1.5"/></svg>${escape(p[countField] ?? 0)}</span></div><div class="pub-body"><div class="pub-text"><div class="pub-meta"><time>${escape(p.accepted_at?.slice(0, 10))}</time><a class="identity" href="/?key=${encodeURIComponent(p.public_key?.x ?? "")}" title="${escape(p.public_key?.x)}">${escape(p.public_key?.x?.slice(0, 16))}…</a>${p.revoked ? "<span>revoked key</span>" : ""}</div>${String(p.abstract).length > 240 ? `<details class="abstract-details"><summary><span>${escape(String(p.abstract).slice(0, 240))}…</span><span class="abstract-toggle"> Read abstract</span></summary><p class="summary">${escape(p.abstract)}</p></details>` : `<p class="summary">${escape(p.abstract)}</p>`}${associations(p)}<div class="categories">${(p.categories ?? []).map((c: ObjectValue) => `<a href="/?scheme=${encodeURIComponent(c.scheme)}&code=${encodeURIComponent(c.code)}">${escape(c.code)}</a>`).join("")}</div></div></div></article>`;
}
export function readerShell(id = ""): string {
  return `<section class="reader"><h1>Open a publication</h1><p>Read a local ZIP offline, or retrieve a signed publication from its archives.</p><label class="file-input">Choose a local SCI ZIP <input type="file" id="local-file" accept=".zip"></label><form method="get" action="/reader"><label>Publication SHA-256<input name="sha" value="${escape(id)}" pattern="[0-9a-f]{64}" required placeholder="Full 64-character hash"></label><label>Archive descriptor (optional)<input name="archive" type="url" placeholder="https://archive.example/sci/archive.json"></label><button>Retrieve & verify</button></form><p id="status" role="status">Local files stay on this device. Opening a local ZIP makes no network requests.</p><section id="verified"></section></section><script type="module" src="/reader.js"></script>`;
}

export function subjectOptions(
  scheme: string | null,
  code: string | null,
): string {
  const selected = scheme && code ? `${scheme}:${code}` : "";
  const known = subjects.categories.some(
    (c) => scheme === "arxiv" && c.code === code,
  );
  return (
    `<option value="">All subjects</option>${selected && !known ? `<option selected value="${escape(selected)}">${escape(code)}</option>` : ""}` +
    subjects.groups
      .map(
        (g) =>
          `<optgroup label="${escape(g.label)}">${subjects.categories
            .filter((c) => c.group === g.id)
            .map(
              (c) =>
                `<option value="arxiv:${escape(c.code)}" ${selected === "arxiv:" + c.code ? "selected" : ""}>${escape(c.label)} (${escape(c.code)})</option>`,
            )
            .join("")}</optgroup>`,
      )
      .join("")
  );
}

export function associations(p: ObjectValue): string {
  const current = p.current_accounts ?? [];
  const atAdmission = p.admission_accounts ?? [];
  const values = [
    ...current.map((a: ObjectValue) => ({
      ...a,
      status: "current at last check",
    })),
    ...atAdmission
      .filter(
        (a: ObjectValue) =>
          !current.some((c: ObjectValue) => c.type === a.type && c.id === a.id),
      )
      .map((a: ObjectValue) => ({ ...a, status: "verified at admission" })),
  ];
  if (!values.length) return "";
  return `<div class="associations small">${values.map((a: ObjectValue) => `<span>${escape(a.type)}: ${escape(a.id)} · ${escape(a.status)}</span>`).join("<br>")}${p.association_checked_at ? `<span> · checked ${escape(p.association_checked_at)}</span>` : ""}</div>`;
}
