import {
  descriptor as archiveDescriptor,
  expandTemplate,
  manifest,
  parseJSON,
  record,
  unzip,
  verify,
  verifyProofs,
  type Publication,
} from "@sci/protocol";
import MarkdownIt from "markdown-it";
import { FREETSA_ROOT } from "../../supabase/functions/_shared/freetsa.js";
import { imageType } from "./media.js";
const status = document.querySelector<HTMLElement>("#status")!;
const target = document.querySelector<HTMLElement>("#verified")!;
let blobs: string[] = [];
const say = (s: string): void => {
  status.textContent = s;
};
async function bounded(url: string, limit = 67108864): Promise<Uint8Array> {
  const parsed = new URL(url, location.href);
  if (parsed.protocol !== "https:" && parsed.origin !== location.origin)
    throw new Error("HTTPS required");
  const response = await fetch(url, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok || !response.body)
    throw new Error("Source unavailable or inaccessible to this browser");
  const reader = response.body.getReader();
  let total = 0;
  const parts: Uint8Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new Error("Reader memory limit");
    }
    parts.push(value);
  }
  const data = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    data.set(p, offset);
    offset += p.length;
  }
  return data;
}
function render(p: Publication, onlineMode = false): void {
  for (const u of blobs) URL.revokeObjectURL(u);
  blobs = [];
  target.replaceChildren();
  const title = document.createElement("h1");
  title.textContent = p.metadata.title;
  target.append(title);
  const abstract = document.createElement("p");
  abstract.className = "abstract";
  abstract.textContent = p.metadata.abstract;
  target.append(abstract);
  const evidence = document.createElement("p");
  evidence.className = "evidence";
  evidence.textContent = `Complete bundle verified · ${p.baseline ? "Baseline" : "Non-baseline"} · sha256:${p.id}`;
  target.append(evidence);
  const signer = document.createElement("p");
  signer.className = "signer";
  signer.textContent =
    "Signer: " +
    p.manifest.public_key.x +
    " · Associations, current revocation and timestamps not checked.";
  target.append(signer);
  const md = new MarkdownIt({
    html: false,
    linkify: false,
    typographer: false,
  });
  const localURL = (
    path: string,
    mime = "application/octet-stream",
  ): string => {
    const raw = p.entries[path];
    const url = URL.createObjectURL(
      new Blob([raw as BlobPart], { type: mime }),
    );
    blobs.push(url);
    return url;
  };
  md.renderer.rules.image = (tokens, index) => {
    const token = tokens[index],
      path = token.attrGet("src") ?? "",
      raw = p.entries[path];
    if (!raw) return md.utils.escapeHtml(token.content);
    const mime = imageType(raw);
    if (!mime) return md.utils.escapeHtml(token.content);
    return `<img src="${localURL(path, mime)}" alt="${md.utils.escapeHtml(token.content)}" loading="lazy">`;
  };
  md.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
    const token = tokens[index],
      href = token.attrGet("href") ?? "";
    if (Object.hasOwn(p.manifest.files, href)) {
      token.attrSet("href", localURL(href));
      token.attrSet("download", href.split("/").at(-1)!);
    } else if (!/^https?:\/\//i.test(href) && !href.startsWith("#"))
      token.attrSet("href", "#");
    token.attrSet("rel", "noopener noreferrer");
    return renderer.renderToken(tokens, index, options);
  };
  const readme = document.createElement("div");
  readme.className = "readme";
  readme.innerHTML = md.render(
    new TextDecoder().decode(p.entries["README.md"]),
  );
  target.append(readme);
  for (const item of p.metadata.display ?? []) {
    const raw = p.entries[item.path];
    if (!raw) continue;
    const mime = imageType(raw);
    if (mime) {
      const url = URL.createObjectURL(
        new Blob([raw as BlobPart], { type: mime }),
      );
      blobs.push(url);
      const figure = document.createElement("figure"),
        image = document.createElement("img");
      image.src = url;
      image.alt = item.caption ?? item.path;
      image.loading = "lazy";
      figure.append(image);
      if (item.caption) {
        const caption = document.createElement("figcaption");
        caption.textContent = item.caption;
        figure.append(caption);
      }
      target.append(figure);
    } else if (/\.(txt|md|csv)$/i.test(item.path)) {
      const text = document.createElement("pre");
      text.textContent = new TextDecoder().decode(raw);
      target.append(text);
    }
  }
  const list = document.createElement("ul");
  for (const [path, raw] of Object.entries(p.entries)) {
    const a = document.createElement("a"),
      li = document.createElement("li");
    const url = URL.createObjectURL(
      new Blob([raw as BlobPart], { type: "application/octet-stream" }),
    );
    blobs.push(url);
    a.href = url;
    a.download = path.split("/").at(-1)!;
    a.textContent = `${path} (${raw.length} bytes)`;
    li.append(a);
    list.append(li);
  }
  target.append(list);
  const evidenceButton = document.createElement("button");
  evidenceButton.textContent = "Check online key and timestamp evidence";
  evidenceButton.addEventListener("click", () => {
    void onlineEvidence(p);
  });
  target.append(evidenceButton);
  if (onlineMode) void onlineEvidence(p);
  say(
    "Complete bundle verified. Publication content is untrusted; verification establishes bytes and signature.",
  );
}
document
  .querySelector<HTMLInputElement>("#local-file")
  ?.addEventListener("change", async (event) => {
    try {
      target.replaceChildren();
      const file = (event.target as HTMLInputElement).files?.[0];
      if (!file) return;
      if (file.size > 67108864) throw new Error("Local reader limit: 64 MiB");
      say("Verifying local bytes…");
      render(verify(unzip(new Uint8Array(await file.arrayBuffer()))));
    } catch (e) {
      say(String(e));
    }
  });
async function online(): Promise<void> {
  const q = new URLSearchParams(location.search),
    id =
      document.querySelector<HTMLElement>("#publication-id")?.dataset.id ??
      q.get("sha");
  if (!id) return;
  if (!/^[0-9a-f]{64}$/.test(id))
    throw new Error("Full publication ID required");
  await bounded("/api/publications/" + id + "/access", 65536);
  const explicit = q.getAll("archive").filter(Boolean);
  const descriptors = explicit.length
    ? explicit
    : (parseJSON(await bounded("/api/publications/" + id + "/sources", 65536))
        .descriptors as string[]);
  for (const source of descriptors) {
    try {
      const d = archiveDescriptor(await bounded(source, 65536), "archive");
      if (typeof d.bundle_url === "string") {
        const url = expandTemplate(d.bundle_url, { id, id2: id.slice(0, 2) });
        render(verify(unzip(await bounded(url)), id), true);
        return;
      }
      const entry = (path: string) =>
        bounded(expandTemplate(d.entry_url, { id, id2: id.slice(0, 2), path }));
      const mb = await entry("manifest.json"),
        sig = await entry("manifest.json.sig"),
        m = manifest(mb, sig, id);
      const entries: Record<string, Uint8Array> = {
        "manifest.json": mb,
        "manifest.json.sig": sig,
      };
      let total = mb.length + sig.length;
      for (const [path, e] of Object.entries(m.files)) {
        total += e.bytes;
        if (total > 67108864) throw new Error("Reader memory limit");
        entries[path] = await entry(path);
      }
      render(verify(entries, id), true);
      return;
    } catch {
      /* Try every supplied source against the same ID. */
    }
  }
  throw new Error(
    "No accessible verified source. Try another archive or choose a local ZIP.",
  );
}
void online().catch((e) => say(String(e)));

async function onlineEvidence(p: Publication): Promise<void> {
  const status = document.createElement("p");
  target.append(status);
  let revocation = "No verified revocation retrieved; current status unknown.";
  try {
    const base = "/api/keys/" + p.manifest.public_key.x + "/revocation/";
    const raw = await bounded(base + "revocation.json", 65536),
      sig = await bounded(base + "revocation.json.sig", 64);
    record(raw, sig, "revocation", {
      expected_public_key_x: p.manifest.public_key.x,
    });
    revocation = "Signing key is revoked.";
  } catch {
    /* A missing source does not prove absence. */
  }
  let timestamp = "No trusted timestamp retrieved.";
  try {
    const proof = await bounded(
        "/api/publications/" + p.id + "/timestamps",
        1048576,
      ),
      crl = await bounded("https://www.freetsa.org/crl/root_ca.crl", 1048576);
    const checked = await verifyProofs(proof, p.entries["manifest.json.sig"], {
      anchors: [FREETSA_ROOT],
      crls: [crl],
      now: new Date(),
    });
    const valid = checked.proofs.filter(
      (v: { result: string }) => v.result === "verified",
    );
    if (valid.length)
      timestamp =
        "Verified timestamp: " +
        valid.map((v: { gen_time: string }) => v.gen_time).join(", ");
  } catch {
    /* CORS or unavailable proof remains separate from bundle verification. */
  }
  status.textContent = revocation + " " + timestamp;
}
