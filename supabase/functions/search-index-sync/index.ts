import { productionDeps } from "../_shared/config.ts";
import { sqlArg } from "../_shared/db.ts";
import { ApiError, GATEWAY_SECRET_HEADER, jsonResponse, readBody, requireSecret, serveJson } from "../_shared/http.ts";
import { isDigest } from "../_shared/sci.ts";

const deps = productionDeps();

Deno.serve(serveJson(async (request) => {
  await requireSecret(request, GATEWAY_SECRET_HEADER, deps.config.gatewaySecret);
  const url = new URL(request.url);
  if (url.searchParams.has("moderation")) {
    return jsonResponse(200, await deps.db.call("search_index_moderation", []));
  }
  if (url.searchParams.has("graph")) {
    return jsonResponse(200, await deps.db.call("search_index_graph", []));
  }
  if (url.searchParams.get("ack") === "1") {
    const raw = new TextDecoder().decode(await readBody(request, 16000));
    let entries: unknown;
    try {
      entries = JSON.parse(raw);
    } catch {
      throw new ApiError(400, "invalid_batch", "Invalid search index acknowledgement");
    }
    if (
      !Array.isArray(entries) || entries.length > 150 ||
      entries.some((e) =>
        !e || typeof e.id !== "string" || !isDigest(e.id) ||
        typeof e.revision !== "string" || !/^[1-9][0-9]{0,17}$/.test(e.revision)
      )
    ) {
      throw new ApiError(400, "invalid_batch", "Invalid search index acknowledgement");
    }
    await deps.db.call("ack_search_index_batch", [sqlArg.jsonb(entries)]);
    return jsonResponse(200, { ok: true });
  }
  const after = url.searchParams.get("after");
  if (after !== null && after !== "" && !isDigest(after)) {
    throw new ApiError(400, "invalid_cursor", "Invalid search index cursor");
  }
  const [rows, policyVersion] = await Promise.all([
    deps.db.call("search_index_batch", [
      sqlArg.text(after),
      sqlArg.boolean(url.searchParams.get("projection") === "1"),
    ]),
    after === null ? deps.db.call("search_index_policy_version", []) : undefined,
  ]);
  return jsonResponse(200, { rows, policy_version: policyVersion });
}, deps.log));
