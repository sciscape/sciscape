import postgres from "npm:postgres@3.4.7";
import { Database } from "../_shared/store.ts";
import { SafeTransport } from "../_shared/transport.ts";
import { handler } from "../_shared/service.ts";
const sql = postgres(Deno.env.get("SCISCAPE_DATABASE_URL")!, {
  max: 3,
  prepare: false,
  ssl: "require",
});
Deno.serve(async (request: Request) => {
  const secret = Deno.env.get("SCISCAPE_GATEWAY_SECRET");
  if (!secret || request.headers.get("x-sciscape-gateway") !== secret)
    return new Response("Forbidden", { status: 403 });
  const path = request.headers.get("x-sciscape-path");
  if (!path?.startsWith("/api/"))
    return new Response("Bad request", { status: 400 });
  if (path === "/api/internal/jobs") {
    const { runJob } = await import("../run-jobs/index.ts");
    return Response.json(await runJob(sql));
  }
  const routed = new Request("https://sciscape.io" + path, request);
  return handler(new Database(sql), new SafeTransport())(
    routed,
    request.headers.get("x-sciscape-client-ip") ?? "unknown",
  );
});
