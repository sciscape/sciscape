/** Bounded, verified file reads from registered public catalog archives. */
import type { Deps } from "../_shared/config.ts";
import { sqlArg } from "../_shared/db.ts";
import {
  ApiError,
  GATEWAY_SECRET_HEADER,
  parseStrictObject,
  readBody,
  requireJsonContentType,
  requireSecret,
  serveJson,
} from "../_shared/http.ts";
import { VERIFICATION_BUDGET } from "../_shared/policy.ts";
import { isDigest, isValidManifestPath, openPublication } from "../_shared/sci.ts";

export const MAX_FILE_BYTES = 16 * 1024 * 1024;

async function requireCatalog(deps: Deps, id: string): Promise<void> {
  const state = await deps.db.call<{ state: string }>("publication_page_state", [sqlArg.text(id)]);
  if (state?.state === "blocked") throw new ApiError(410, "unavailable", "Publication unavailable");
  if (state?.state === "unknown" || state?.state === "lookup_only") {
    throw new ApiError(404, "not_found", "Publication not in the public catalog");
  }
  if (state?.state !== "catalog") throw new ApiError(503, "unavailable", "Catalog temporarily unavailable", true);
}

export async function handleRead(req: Request, deps: Deps): Promise<Response> {
  await requireSecret(req, GATEWAY_SECRET_HEADER, deps.config.gatewaySecret);
  requireJsonContentType(req);
  const input = parseStrictObject(await readBody(req, 2048), ["id", "path"]);
  const id = input.get("id");
  const path = input.get("path");
  if (typeof id !== "string" || !isDigest(id) || typeof path !== "string" || !isValidManifestPath(path)) {
    throw new ApiError(400, "malformed_request", "Expected a publication digest and a manifest file path");
  }
  await requireCatalog(deps, id);
  const sources = await deps.db.call<{ descriptors: string[] }>("lookup_sources", [sqlArg.text(id)]);
  if (!Array.isArray(sources?.descriptors) || sources.descriptors.some((d) => typeof d !== "string")) {
    throw new ApiError(503, "unavailable", "Publication sources unavailable", true);
  }
  const signal = AbortSignal.timeout(30_000);
  for (const descriptor of sources.descriptors.slice(0, 8)) {
    let bytes: Uint8Array;
    try {
      const publication = await openPublication([descriptor], id, {
        fetch: deps.fetch,
        signal,
        budget: VERIFICATION_BUDGET,
      });
      const file = publication.manifest.files.get(path);
      if (!file) throw new ApiError(404, "not_found", "File is not listed in the signed publication");
      if (file.bytes > MAX_FILE_BYTES) {
        throw new ApiError(413, "file_too_large", "Use the SCI reader for files larger than 16 MiB");
      }
      // Verify the metadata as well as the requested file; never render publisher code.
      await publication.readMetadata();
      bytes = await publication.readFile(path);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (signal.aborted) break;
      continue;
    }
    // A publication or its source can be blocked while retrieval is in flight.
    await requireCatalog(deps, id);
    const latest = await deps.db.call<{ descriptors: string[] }>("lookup_sources", [sqlArg.text(id)]);
    if (!latest?.descriptors?.includes(descriptor)) continue;
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        "content-type": "application/octet-stream",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }
  throw new ApiError(
    503,
    "source_unavailable",
    "Could not retrieve a verified copy from the registered archives",
    true,
  );
}

export function createHandler(getDeps: () => Deps): (req: Request) => Promise<Response> {
  return serveJson((req) => handleRead(req, getDeps()));
}
