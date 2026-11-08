import type { ObjectValue } from "@sci/protocol";
import { escape, layout, readerShell, row, subjectOptions } from "./html.js";
export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  PUBLIC_ORIGIN: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  GATEWAY_SECRET: string;
}
const idPattern = /^[0-9a-f]{64}$/;
const response = (body: string, status = 200, noindex = false): Response =>
  new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self' https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      ...(noindex ? { "x-robots-tag": "noindex" } : {}),
    },
  });
function json(o: unknown, status = 200): Response {
  return new Response(JSON.stringify(o), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
    },
  });
}
async function backend(
  path: string,
  env: Env,
  request?: Request,
): Promise<Response> {
  if (!env.SUPABASE_URL || !env.GATEWAY_SECRET)
    throw new Error("service_unconfigured");
  const headers = new Headers({
    "x-sciscape-gateway": env.GATEWAY_SECRET,
    "x-sciscape-path": path,
    "x-sciscape-client-ip":
      request?.headers.get("cf-connecting-ip") ?? "gateway",
  });
  if (request?.headers.get("content-type"))
    headers.set("content-type", request.headers.get("content-type")!);
  return fetch(env.SUPABASE_URL + "/functions/v1/api", {
    method: request?.method ?? "GET",
    headers,
    body: request?.method === "POST" ? request.body : undefined,
    redirect: "error",
  });
}
async function catalog(
  path: string,
  env: Env,
  request?: Request,
): Promise<Response> {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY)
    throw new Error("service_unconfigured");
  return fetch(env.SUPABASE_URL + "/rest/v1/" + path, {
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: "Bearer " + env.SUPABASE_ANON_KEY,
      "Accept-Profile": "sciscape_catalog_v1",
      ...(request?.headers.has("range")
        ? { Range: request.headers.get("range")! }
        : {}),
      ...(request?.headers.has("range-unit")
        ? { "Range-Unit": request.headers.get("range-unit")! }
        : {}),
      ...(request?.headers.has("prefer")
        ? { Prefer: request.headers.get("prefer")! }
        : {}),
    },
    redirect: "error",
  });
}
async function data(r: Response): Promise<any> {
  if (!r.ok) throw new Error("backend unavailable");
  return r.json();
}
const discovery = (origin: string): ObjectValue => ({
  schema: "sci-index/0.1",
  publication_lookup_url: origin + "/api/publications/{id}/sources",
  revocation_lookup_url: origin + "/api/keys/{x}/revocation/{file}",
  timestamp_lookup_url: origin + "/api/publications/{id}/timestamps",
  submit_url: origin + "/api/submit/publication",
  policy_url: origin + "/api/policy",
  docs_url: origin + "/api/docs",
  api_schema: "sciscape-api/0.1",
  revocation_url: origin + "/api/submit/key_revocation",
  report_url: origin + "/api/submit/report",
  timestamp_submit_url: origin + "/api/submit/timestamp",
  catalog_schema: "sciscape_catalog_v1",
  catalog_url: origin + "/api/catalog",
  publication_url: origin + "/p/{id}",
  reader_url: origin + "/reader?sha={id}",
});
export async function handle(request: Request, env: Env): Promise<Response> {
  const u = new URL(request.url),
    path = u.pathname,
    origin = env.PUBLIC_ORIGIN || u.origin;
  try {
    if (path === "/.well-known/sci/index.json") return json(discovery(origin));
    if (path === "/api/policy")
      return json({
        schema: "sciscape-policy/0.1",
        baseline_only: true,
        qualifying_association: "registrable_domain_icann",
        limits: {
          zip_bytes: 67108864,
          manifest_entries: 1000,
          request_bytes: 1048576,
          descriptors: 8,
          submissions_per_ip_per_second: 1,
          deadline_seconds: 120,
        },
        tsa: {
          url: "https://freetsa.org/tsr",
          trust_anchor: "https://freetsa.org/files/cacert.pem",
          automatic_fallback: false,
          acquisition: "durable_jobs",
        },
        source_policy:
          "HTTPS public IP destinations; DNS pinned to TLS; claim redirects rejected",
        status: "alpha",
      });
    if (path === "/api/docs")
      return response(
        layout(
          "Publish",
          `<main class="prose"><div class="eyebrow">PUBLISHING WITHOUT A CENTRAL ARCHIVE</div><h1>Your work. Your signature.</h1><p>Prepare and verify your publication locally, host it in an external archive, then register its location.</p><pre>sci keygen\nsci license ./draft\nsci sign ./draft --no-timestamp --output ./campaign\nsci publish ./campaign --to https://github.com/OWNER/REPO\nsci submit ID --archive DESCRIPTOR --to ${escape(origin)}</pre><p>Catalog admission requires a verified association with a registrable domain. Without one, verified sources remain available by publication ID.</p><a href="https://github.com/azaho/sci-dev/tree/main/cli">CLI documentation</a> · <a href="/api/policy">Service policy</a></main>`,
        ),
      );
    if (path.startsWith("/api/catalog/")) {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method))
        return json(
          {
            error: {
              code: "read_only",
              message: "Catalog is read-only",
              retryable: false,
            },
          },
          405,
        );
      if (request.method === "OPTIONS")
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "GET,HEAD,OPTIONS",
            "access-control-allow-headers":
              "Accept-Profile,Range,Range-Unit,Prefer",
            "access-control-expose-headers": "Content-Range,Range-Unit",
          },
        });
      const table = path.slice("/api/catalog/".length);
      if (
        !["publications", "citations", "citation_counts", "totals"].includes(
          table,
        )
      )
        return json({ error: "not_found" }, 404);
      const upstream = await catalog(table + u.search, env, request);
      const headers = new Headers({
        "content-type": "application/json",
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
        "access-control-expose-headers": "Content-Range,Range-Unit",
      });
      for (const name of ["content-range", "range-unit"])
        if (upstream.headers.has(name))
          headers.set(name, upstream.headers.get(name)!);
      if (!upstream.ok)
        return json(
          {
            code: "catalog_unavailable",
            message: "Catalog query could not be completed",
            details: null,
            hint: null,
          },
          upstream.status >= 500 ? 503 : 400,
        );
      return new Response(request.method === "HEAD" ? null : upstream.body, {
        status: upstream.status,
        headers,
      });
    }
    if (path.startsWith("/api/")) {
      if (
        !/^\/api\/(?:submit\/(?:publication|key_revocation|report|timestamp)|publications\/[0-9a-f]{64}\/(?:sources|timestamps|access)|keys\/[A-Za-z0-9_-]{43}\/revocation\/revocation\.json(?:\.sig(?:\.tsr)?)?)$/.test(
          path,
        )
      )
        return json({ error: "not_found" }, 404);
      return backend(path, env, request);
    }
    if (path === "/reader") {
      const allowed = new Set(["sha", "archive"]);
      if (
        [...u.searchParams.keys()].some((k) => !allowed.has(k)) ||
        u.searchParams.getAll("sha").length > 1
      )
        return response("Invalid reader parameters", 400, true);
      const id = u.searchParams.get("sha") ?? "",
        archives = u.searchParams.getAll("archive").filter(Boolean);
      if ((id && !idPattern.test(id)) || (archives.length && !id))
        return response("Full publication hash required", 400, true);
      for (const a of archives) {
        const url = new URL(a);
        if (url.protocol !== "https:" || url.username || url.password)
          return response("HTTPS archive URL required", 400, true);
      }
      if (id) {
        const s = await data(
          await backend("/api/publications/" + id + "/state", env),
        );
        if (s.blocked) return response("Publication unavailable", 410, true);
      }
      return response(layout("Reader", readerShell(id)), 200, true);
    }
    if (path.startsWith("/p/")) {
      const id = path.slice(3);
      if (!/^[0-9a-f]{12,64}$/.test(id))
        return response(
          "Use 12–64 lowercase hexadecimal characters, or search the catalog.",
          400,
          true,
        );
      if (id.length < 64) {
        const matches = await data(await backend("/api/prefix/" + id, env));
        if (matches.length === 1)
          return new Response(null, {
            status: 302,
            headers: {
              location: "/p/" + matches[0].id,
              "x-robots-tag": "noindex",
              "cache-control": "no-store",
            },
          });
        return response(
          layout(
            "Publication matches",
            `<main class="prose"><h1>${matches.length ? "Choose a publication" : "No matches"}</h1>${matches
              .slice(0, 20)
              .map(
                (p: ObjectValue) =>
                  `<p><a href="/p/${p.id}">${escape(p.title ?? p.id)}</a></p>`,
              )
              .join(
                "",
              )}${matches.length > 20 ? "<p>Use a longer prefix.</p>" : ""}</main>`,
          ),
          matches.length ? 200 : 404,
          true,
        );
      }
      const state = await data(
        await backend("/api/publications/" + id + "/state", env),
      );
      if (state.blocked) return response("Publication unavailable", 410, true);
      if (!state.exists)
        return response(
          layout(
            "Unknown publication",
            `<main class="prose"><h1>Not in this index.</h1><a href="/reader?sha=${id}">Open with an archive or local ZIP</a></main>`,
          ),
          404,
          true,
        );
      if (!state.accepted_at)
        return new Response(null, {
          status: 302,
          headers: {
            location: "/reader?sha=" + id,
            "x-robots-tag": "noindex",
            "cache-control": "no-store",
          },
        });
      const citations = await data(
        await catalog(
          "citations?source_id=eq." + id + "&order=position.asc&limit=100",
          env,
        ),
      );
      const body = `<main class="prose"><div class="eyebrow">CATALOG METADATA · ${escape(state.accepted_at)}</div><h1>${escape(state.metadata.title)}</h1><p class="abstract">${escape(state.metadata.abstract)}</p><p class="signer">${escape(state.public_key.x)}</p><h2>Citations</h2><ol>${citations.map((c: ObjectValue) => `<li>${/^sci:sha256:[0-9a-f]{64}$/.test(c.target) ? `<a href="/p/${c.target.slice(11)}">${escape(c.target)}</a>` : /^https?:\/\//.test(c.target) ? `<a rel="noopener noreferrer" href="${escape(c.target)}">${escape(c.target)}</a>` : escape(c.target)}${c.reason ? ` — ${escape(c.reason)}` : ""}</li>`).join("")}</ol><div id="publication-id" data-id="${id}"></div><p id="status" role="status">Retrieving verified content…</p><section id="verified"></section><p><a href="/reader?sha=${id}">Try another archive or local ZIP</a></p></main><script type="module" src="/reader.js"></script>`;
      return response(layout(state.metadata.title, body, origin + "/p/" + id));
    }
    if (path === "/robots.txt")
      return new Response(
        `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`,
        { headers: { "content-type": "text/plain" } },
      );
    if (
      path === "/sitemap.xml" ||
      /^\/sitemaps\/publications-\d+\.xml$/.test(path)
    ) {
      const totals = await data(await catalog("totals", env)),
        count = Number(totals[0]?.publications ?? 0),
        shards = Math.ceil(count / 100);
      if (path === "/sitemap.xml")
        return new Response(
          `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${Array.from({ length: shards }, (_, n) => `<sitemap><loc>${origin}/sitemaps/publications-${n}.xml</loc></sitemap>`).join("")}</sitemapindex>`,
          {
            headers: {
              "content-type": "application/xml",
              "cache-control": "no-store",
            },
          },
        );
      const part = Number(path.match(/publications-(\d+)\.xml/)?.[1]);
      if (!Number.isSafeInteger(part) || part >= shards)
        return response("Not found", 404);
      const all = await data(
        await catalog(
          `publications?select=id&order=id.asc&limit=100&offset=${part * 100}`,
          env,
        ),
      );
      return new Response(
        `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${all.map((p: ObjectValue) => `<url><loc>${origin}/p/${p.id}</loc></url>`).join("")}</urlset>`,
        {
          headers: {
            "content-type": "application/xml",
            "cache-control": "no-store",
          },
        },
      );
    }
    if (path === "/") {
      const allowed = [
        "q",
        "prefix",
        "scheme",
        "subject",
        "code",
        "domain",
        "key",
        "sort",
        "cursor",
      ];
      if ([...u.searchParams.keys()].some((k) => !allowed.includes(k)))
        return response("Unknown filter", 400, true);
      const sort = u.searchParams.get("sort") ?? "latest",
        sorts: Record<string, string> = {
          latest: "accepted_at",
          cited: "citing_publications",
          cited24h: "citing_publications_24h",
          cited48h: "citing_publications_48h",
          cited7d: "citing_publications_7d",
        };
      if (!(sort in sorts)) return response("Unknown sort", 400, true);
      const subject = u.searchParams.get("subject");
      if (
        subject &&
        (!/^[a-z0-9][a-z0-9._-]*:.+$/.test(subject) ||
          u.searchParams.has("scheme") ||
          u.searchParams.has("code"))
      )
        return response("Invalid subject filter", 400, true);
      const scheme = subject
          ? subject.slice(0, subject.indexOf(":"))
          : u.searchParams.get("scheme"),
        code = subject
          ? subject.slice(subject.indexOf(":") + 1)
          : u.searchParams.get("code");
      if (Boolean(scheme) !== Boolean(code))
        return response("Specify scheme and code together", 400, true);
      const params = new URLSearchParams({
        order:
          sort === "latest"
            ? "accepted_at.desc,id.desc"
            : sorts[sort] + ".desc,accepted_at.desc,id.desc",
        limit: "21",
      });
      if (u.searchParams.get("q"))
        params.set("search_text", "plfts(simple)." + u.searchParams.get("q"));
      if (scheme)
        params.set("categories", "cs." + JSON.stringify([{ scheme, code }]));
      if (u.searchParams.get("domain"))
        params.set(
          "admission_accounts",
          "cs." +
            JSON.stringify([
              { type: "domain", id: u.searchParams.get("domain") },
            ]),
        );
      if (u.searchParams.get("key"))
        params.set("public_key->>x", "eq." + u.searchParams.get("key"));
      if (u.searchParams.get("prefix")) {
        const prefix = u.searchParams.get("prefix")!;
        if (!/^[0-9a-f]{1,63}$/.test(prefix))
          return response("Invalid prefix", 400, true);
        params.set("id", "like." + prefix + "*");
      }
      const filters = Object.fromEntries(
        [...u.searchParams]
          .filter(([k]) => k !== "cursor")
          .sort(([a], [b]) => a.localeCompare(b)),
      );
      if (u.searchParams.has("cursor")) {
        try {
          const cursor = JSON.parse(
            atob(
              u.searchParams
                .get("cursor")!
                .replaceAll("-", "+")
                .replaceAll("_", "/"),
            ),
          );
          if (
            JSON.stringify(cursor.filters) !== JSON.stringify(filters) ||
            cursor.sort !== sort ||
            !idPattern.test(cursor.id) ||
            typeof cursor.time !== "string" ||
            !/^\d{4}-\d\d-\d\dT[0-9:.]+(?:Z|[+]00:00)$/.test(cursor.time) ||
            !Number.isFinite(Date.parse(cursor.time))
          )
            throw new Error("cursor");
          const tail = `accepted_at.lt.${cursor.time},and(accepted_at.eq.${cursor.time},id.lt.${cursor.id})`;
          if (sort === "latest") params.set("or", "(" + tail + ")");
          else {
            if (!Number.isSafeInteger(cursor.count) || cursor.count < 0)
              throw new Error("cursor");
            params.set(
              "or",
              `(${sorts[sort]}.lt.${cursor.count},and(${sorts[sort]}.eq.${cursor.count},or(${tail})))`,
            );
          }
        } catch {
          return response("Invalid or mismatched cursor", 400, true);
        }
      }
      const [rows, totals] = await Promise.all([
        data(await catalog("publications?" + params, env)),
        data(await catalog("totals", env)),
      ]);
      let next = "";
      if (rows.length > 20) {
        const last = rows[19],
          nextURL = new URL(u);
        nextURL.searchParams.set(
          "cursor",
          btoa(
            JSON.stringify({
              filters,
              sort,
              id: last.id,
              time: last.accepted_at,
              count: sort === "latest" ? 0 : last[sorts[sort]],
            }),
          )
            .replaceAll("+", "-")
            .replaceAll("/", "_")
            .replaceAll("=", ""),
        );
        next = `<a class="more" rel="next" href="${escape(nextURL.pathname + nextURL.search)}">Load more</a>`;
      }
      const main = `<div class="layout"><section aria-label="Publications"><form id="filters"><div class="search-row"><label class="sr-only" for="search">Search publications</label><input id="search" type="search" name="q" value="${escape(u.searchParams.get("q") ?? "")}" placeholder="Search publications"><button class="filter-button">Search</button></div><div class="filter-row"><select name="subject" aria-label="Subject">${subjectOptions(scheme, code)}</select><input id="publisher" aria-label="Publisher key" name="key" value="${escape(u.searchParams.get("key") ?? "")}" placeholder="All publishers"><select id="sort" aria-label="Sort publications" name="sort">${Object.keys(
        sorts,
      )
        .map(
          (s) =>
            `<option value="${s}" ${s === sort ? "selected" : ""}>${escape({ latest: "Newest first", cited: "Most cited", cited24h: "Most cited · 24h", cited48h: "Most cited · 48h", cited7d: "Most cited · 7d" }[s])}</option>`,
        )
        .join(
          "",
        )}</select></div><details class="extra-filters" ${u.searchParams.get("domain") ? "open" : ""}><summary>More filters</summary><input aria-label="Publisher domain" name="domain" value="${escape(u.searchParams.get("domain") ?? "")}" placeholder="Publisher domain"></details>${u.searchParams.get("prefix") ? `<input type="hidden" name="prefix" value="${escape(u.searchParams.get("prefix"))}">` : ""}</form><div id="publications">${
        rows.length
          ? rows
              .slice(0, 20)
              .map((p: ObjectValue) =>
                row(p, sort === "latest" ? "citing_publications" : sorts[sort]),
              )
              .join("")
          : '<p class="empty">No publications match these filters.</p>'
      }</div>${next}</section><aside class="about-sidebar"><section><h2>What is SCI?</h2><p>SCI is a protocol for signed scientific publications. Research files can be verified independently of the archive that hosts them.</p><p>Sciscape indexes publications and citations, while the files stay in external archives.</p><p><a href="/reader">Open a publication or local ZIP →</a></p></section><section><h2>Publish a result</h2><p>Prepare your files, sign them locally, and host them in an archive you choose.</p><pre>sci check ./draft
sci sign ./draft
sci publish ./draft --to …</pre><p><a href="/api/docs">Publishing instructions →</a></p></section><section class="sidebar-notes"><p>A verified signature establishes control of a key. It does not establish scientific correctness.</p><p><a href="/api/policy">Index policy</a> · Protocol 0.1 preview</p></section></aside></div>`;
      return response(
        layout("Discover research", main, origin + "/", totals[0] ?? {}),
        200,
        [...u.searchParams.keys()].some((k) => k !== "cursor"),
      );
    }
    return env.ASSETS.fetch(request);
  } catch {
    return path.startsWith("/api/")
      ? json(
          {
            error: {
              code: "service_unavailable",
              message: "Service temporarily unavailable",
              retryable: true,
            },
          },
          503,
        )
      : response(
          layout(
            "Temporarily unavailable",
            '<main class="prose"><h1>We’ll be back shortly.</h1><p>The current catalog and moderation state could not be checked. Please try again.</p></main>',
          ),
          503,
          true,
        );
  }
}
export default {
  fetch: handle,
  async scheduled(_controller: unknown, env: Env): Promise<void> {
    await backend(
      "/api/internal/jobs",
      env,
      new Request("https://sciscape.io/api/internal/jobs", { method: "POST" }),
    );
  },
};
