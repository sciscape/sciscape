import { error, json } from "../_shared/http.ts";
import type { Repository } from "../_shared/store.ts";
export async function handle(
  store: Repository,
  id: string,
  operation: string,
): Promise<Response> {
  const state = await store.state(id);
  if (operation === "state") return json(state);
  if (operation === "access")
    return state.blocked ? error("blocked", 410) : json({ blocked: false });
  if (operation === "sources")
    return json({ descriptors: state.blocked ? [] : state.descriptors });
  const proofs = await store.proofs(id);
  return proofs
    ? new Response(proofs as BodyInit, {
        headers: {
          "content-type": "application/octet-stream",
          "cache-control": "no-store",
          "access-control-allow-origin": "*",
        },
      })
    : error("not_found", 404);
}
