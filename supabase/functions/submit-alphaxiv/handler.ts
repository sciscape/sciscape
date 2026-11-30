import type { Deps } from "../_shared/config.ts";
import { sqlArg } from "../_shared/db.ts";
import { checkBlocks, gatewayRequest, takeRateLimit } from "../_shared/guards.ts";
import { ApiError, jsonResponse, readBody } from "../_shared/http.ts";
import { parseMultipart } from "../_shared/multipart.ts";
import { createSha256, decodePublicKeyX, isObject, parseJsonBytes, toHex, verifyEd25519 } from "../_shared/sci.ts";

const rules = {
  "link.json": { required: true, maxBytes: 1024 },
  "link.json.sig": { required: true, maxBytes: 64 },
} as const;
const digest = /^[0-9a-f]{64}$/;
const paperId = /^[0-9]{4}[.][A-Za-z0-9][A-Za-z0-9._-]{0,149}v[1-9][0-9]{0,5}$/;
const maxPdf = 50 * 1024 * 1024;

function attestedLink(bytes: Uint8Array, signature: Uint8Array) {
  try {
    const record = parseJsonBytes(bytes, { maxDepth: 2 });
    if (!isObject(record) || record.size !== 5 || record.get("schema") !== "sciscape-alphaxiv-link/0.1") {
      throw new Error("Invalid schema or fields");
    }
    const id = record.get("publication_id");
    const paper = record.get("paper_id");
    const hash = record.get("pdf_sha256");
    const key = record.get("key_x");
    if (
      typeof id !== "string" || !digest.test(id) || typeof hash !== "string" || !digest.test(hash) ||
      typeof paper !== "string" || !paperId.test(paper) || typeof key !== "string"
    ) throw new Error("Invalid link fields");
    verifyEd25519(decodePublicKeyX(key), bytes, signature);
    return { id, paper, hash, key };
  } catch {
    throw new ApiError(422, "invalid_link", "Expected a valid signed AlphaXiv link");
  }
}

export async function handleAlphaXiv(req: Request, deps: Deps): Promise<Response> {
  const ip = await gatewayRequest(req, deps);
  await takeRateLimit(deps, `alphaxiv-ip:${ip}`, 1000);
  await checkBlocks(deps, { ip });
  const parts = parseMultipart(await readBody(req, 4096), req.headers.get("content-type"), rules);
  const link = attestedLink(parts.get("link.json")!, parts.get("link.json.sig")!);
  await checkBlocks(deps, { id: link.id, keyX: link.key });

  async function lookup(write: boolean) {
    const recorded = await deps.db.call<{ paper_id: string | null; pdf_sha256: string | null } | null>(
      "alphaxiv_link",
      [
        sqlArg.text(link.id),
        sqlArg.text(link.key),
        sqlArg.text(write ? link.paper : null),
        sqlArg.text(write ? link.hash : null),
      ],
    );
    if (!recorded) {
      throw new ApiError(403, "not_publication_signer", "The admitted publication's active signing key is required");
    }
    if (recorded.paper_id && (recorded.paper_id !== link.paper || recorded.pdf_sha256 !== link.hash)) {
      throw new ApiError(409, "link_conflict", "A different AlphaXiv link is already recorded");
    }
    return recorded.paper_id;
  }

  if (!await lookup(false)) {
    await takeRateLimit(deps, `alphaxiv-signer:${link.key}`, 30_000);
    const hasher = createSha256();
    let count = 0;
    const header = new Uint8Array(5);
    try {
      const response = await deps.fetch(`https://pdfs.assets.alphaxiv.org/${link.paper}.pdf`, { redirect: "error" });
      if (response.status === 429 || response.status >= 500) {
        await response.body?.cancel();
        throw new ApiError(503, "alphaxiv_unavailable", "AlphaXiv is temporarily unavailable", true);
      }
      if (
        response.status !== 200 || !response.body ||
        !/^application\/pdf(?:;|$)/i.test(response.headers.get("content-type") ?? "")
      ) {
        await response.body?.cancel();
        throw new ApiError(422, "pdf_unavailable", "The versioned AlphaXiv PDF is unavailable");
      }
      for await (const chunk of response.body) {
        if (count < header.length) header.set(chunk.subarray(0, header.length - count), count);
        count += chunk.length;
        if (count > maxPdf) throw new ApiError(422, "pdf_too_large", "AlphaXiv PDF exceeds 50 MiB");
        hasher.update(chunk);
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(503, "alphaxiv_unavailable", "Could not check the AlphaXiv PDF", true);
    }
    if (new TextDecoder().decode(header) !== "%PDF-" || toHex(hasher.digest()) !== link.hash) {
      throw new ApiError(422, "pdf_mismatch", "The AlphaXiv PDF doesn't match the signed hash");
    }
    if (!await lookup(true)) throw new ApiError(409, "link_conflict", "This AlphaXiv version is already linked");
  }
  return jsonResponse(200, { id: link.id, url: `https://www.alphaxiv.org/abs/${link.paper}` });
}
