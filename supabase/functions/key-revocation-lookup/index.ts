import { error } from "../_shared/http.ts";
import type { Repository } from "../_shared/store.ts";
export async function handle(
  store: Repository,
  x: string,
  file: string,
): Promise<Response> {
  const raw = await store.revocation(x, file);
  return raw
    ? new Response(raw as BodyInit, {
        headers: {
          "content-type":
            file === "revocation.json"
              ? "application/json"
              : "application/octet-stream",
          "cache-control": "no-store",
          "access-control-allow-origin": "*",
        },
      })
    : error("not_found", 404);
}
