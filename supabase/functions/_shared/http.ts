const ID = /^[0-9a-f]{64}$/;
export function validID(id: unknown): id is string {
  return typeof id === "string" && id.length === 64 && ID.test(id);
}
export function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "Retry-After,Content-Range,Range-Unit",
      "x-content-type-options": "nosniff",
    },
  });
}
export function error(code: string, status: number, message = code): Response {
  return json(
    { error: { code, message, retryable: status === 429 || status === 503 } },
    status,
  );
}
