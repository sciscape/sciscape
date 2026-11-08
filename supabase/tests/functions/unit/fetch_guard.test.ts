import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  checkDestination,
  createGuardedFetch,
  FetchGuardError,
  type FetchLike,
} from "../../../functions/_shared/fetch_guard.ts";
import { isPublicAddress, parseIPv6 } from "../../../functions/_shared/ip.ts";

const PUBLIC = "93.184.216.34";

function resolverOf(table: Record<string, string[]>) {
  return (host: string) => {
    const r = table[host];
    return r ? Promise.resolve(r) : Promise.reject(new FetchGuardError("dns", "no such host"));
  };
}

/** A fake upstream recording requests; responses keyed by URL. */
function upstream(responses: Record<string, () => Response>) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchImpl: FetchLike = (input, init = {}) => {
    seen.push({ url: input, init });
    const r = responses[input];
    return Promise.resolve(r ? r() : new Response("missing", { status: 404 }));
  };
  return { fetchImpl, seen };
}

Deno.test("ip classification refuses non-public ranges", () => {
  for (
    const a of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "198.18.0.1",
      "192.0.2.1",
      "::1",
      "::",
      "fe80::1",
      "fc00::1",
      "fd00:ec2::254",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "64:ff9b::a00:1",
      "2001:db8::1",
      "2002:a00:1::1",
      "2001::1",
    ]
  ) {
    assertEquals(isPublicAddress(a), false, a);
  }
  for (const a of [PUBLIC, "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
    assertEquals(isPublicAddress(a), true, a);
  }
  assertEquals(parseIPv6("1:2:3:4:5:6:7:8:9"), null);
  assertEquals(isPublicAddress("not-an-ip"), false);
});

Deno.test("destination checks: scheme, credentials, names, literals, DNS answers", async () => {
  const opts = { resolve: resolverOf({ "ok.test": [PUBLIC], "mixed.test": [PUBLIC, "10.0.0.5"] }) };
  await checkDestination(new URL("https://ok.test/x"), opts);
  const refused = async (url: string, kind: string) => {
    const e = await assertRejects(() => checkDestination(new URL(url), opts), FetchGuardError);
    assertEquals(e.kind, kind, url);
  };
  await refused("http://ok.test/x", "scheme");
  await refused("ftp://ok.test/x", "scheme");
  await refused("https://user:pw@ok.test/x", "credentials");
  await refused("https://localhost/x", "blocked_destination");
  await refused("https://metadata.google.internal/x", "blocked_destination");
  await refused("https://127.0.0.1/x", "blocked_destination");
  await refused("https://2130706433/x", "blocked_destination"); // decimal 127.0.0.1
  await refused("https://[::1]/x", "blocked_destination");
  await refused("https://169.254.169.254/latest/meta-data", "blocked_destination");
  // DNS rebinding: one private answer among public ones refuses the request.
  await refused("https://mixed.test/x", "blocked_destination");
  await refused("https://nxdomain.test/x", "dns");
});

Deno.test("guarded fetch follows safe redirects and re-checks every hop", async () => {
  const { fetchImpl, seen } = upstream({
    "https://a.test/start": () => new Response(null, { status: 302, headers: { location: "/next" } }),
    "https://a.test/next": () => new Response(null, { status: 301, headers: { location: "https://b.test/final" } }),
    "https://b.test/final": () => new Response("done"),
  });
  const f = createGuardedFetch({ fetchImpl, resolve: resolverOf({ "a.test": [PUBLIC], "b.test": [PUBLIC] }) });
  const res = await f("https://a.test/start", {
    headers: { authorization: "Bearer secret", cookie: "c=1", range: "bytes=0-1" },
  });
  assertEquals(await res.text(), "done");
  assertEquals(seen.map((s) => s.url), ["https://a.test/start", "https://a.test/next", "https://b.test/final"]);
  for (const s of seen) {
    const h = new Headers(s.init.headers);
    assertEquals(h.get("authorization"), null);
    assertEquals(h.get("cookie"), null);
    assertEquals(h.get("range"), "bytes=0-1");
    assertEquals(s.init.redirect, "manual");
    assertEquals(s.init.credentials, "omit");
  }
});

Deno.test("guarded fetch refuses redirects to blocked destinations (incl. rebinding hosts)", async () => {
  const { fetchImpl, seen } = upstream({
    "https://a.test/meta": () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }),
    "https://a.test/meta-https": () =>
      new Response(null, { status: 307, headers: { location: "https://169.254.169.254/latest" } }),
    "https://a.test/rebind": () => new Response(null, { status: 302, headers: { location: "https://rebind.test/" } }),
    "https://a.test/plain": () => new Response(null, { status: 302, headers: { location: "http://b.test/" } }),
  });
  const f = createGuardedFetch({
    fetchImpl,
    resolve: resolverOf({ "a.test": [PUBLIC], "b.test": [PUBLIC], "rebind.test": ["192.168.0.10"] }),
  });
  for (
    const [url, kind] of [
      ["meta", "scheme"],
      ["meta-https", "blocked_destination"],
      ["rebind", "blocked_destination"],
      ["plain", "scheme"],
    ]
  ) {
    const e = await assertRejects(() => f(`https://a.test/${url}`), FetchGuardError);
    assertEquals(e.kind, kind, url);
  }
  assert(seen.every((s) => new URL(s.url).hostname === "a.test"), "blocked hosts never contacted");
});

Deno.test("guarded fetch: redirect modes, hop bound, size limit", async () => {
  const loop = () => new Response(null, { status: 302, headers: { location: "https://a.test/loop" } });
  const { fetchImpl } = upstream({
    "https://a.test/loop": loop,
    "https://a.test/big": () => new Response(new Uint8Array(2048)),
  });
  const f = createGuardedFetch({
    fetchImpl,
    resolve: resolverOf({ "a.test": [PUBLIC] }),
    maxRedirects: 3,
    maxResponseBytes: 1024,
  });
  const manual = await f("https://a.test/loop", { redirect: "manual" });
  assertEquals(manual.status, 302);
  assertEquals(
    (await assertRejects(() => f("https://a.test/loop", { redirect: "error" }), FetchGuardError)).kind,
    "redirect",
  );
  assertEquals((await assertRejects(() => f("https://a.test/loop"), FetchGuardError)).kind, "redirect");
  const big = await f("https://a.test/big");
  await assertRejects(() => big.arrayBuffer());
});

Deno.test("guarded fetch: POST 303 becomes GET; http allowed only when configured", async () => {
  const { fetchImpl, seen } = upstream({
    "https://a.test/post": () => new Response(null, { status: 303, headers: { location: "/after" } }),
    "https://a.test/after": () => new Response("ok"),
    "http://a.test/plain": () => new Response("plain"),
  });
  const f = createGuardedFetch({ fetchImpl, resolve: resolverOf({ "a.test": [PUBLIC] }) });
  await (await f("https://a.test/post", { method: "POST", body: "x", headers: { "content-type": "text/plain" } }))
    .text();
  assertEquals(seen[1].init.method, "GET");
  const g = createGuardedFetch({ fetchImpl, resolve: resolverOf({ "a.test": [PUBLIC] }), allowHttp: true });
  assertEquals(await (await g("http://a.test/plain")).text(), "plain");
});
