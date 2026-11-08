import { json } from "../_shared/http.ts";
import type { Repository } from "../_shared/store.ts";
export async function handle(
  store: Repository,
  prefix: string,
): Promise<Response> {
  return json(await store.prefix(prefix));
}
