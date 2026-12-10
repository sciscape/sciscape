import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { isQualifyingAccount, isQualifyingPublicationAccount } from "../../../functions/_shared/association.ts";
import { loadConfig, splitPem } from "../../../functions/_shared/config.ts";
import { isRefusal, mapDbError, refusalError, serializeArg, sqlArg } from "../../../functions/_shared/db.ts";
import {
  ApiError,
  clientIp,
  constantTimeEqual,
  errorResponse,
  parseStrictObject,
  readBody,
  requireSecret,
  serveJson,
} from "../../../functions/_shared/http.ts";
import { parseMultipart } from "../../../functions/_shared/multipart.ts";
import { isSameSiteClaimRedirect } from "../../../functions/_shared/retrieval.ts";
import { icannSuffixRules, parseSuffixList, registrableDomain } from "../../../functions/_shared/psl.ts";
import { PSL_ICANN_TEXT, PSL_SOURCE } from "../../../functions/_shared/psl/icann.ts";
import { sha256Hex, verifyTimestampFile } from "../../../functions/_shared/sci.ts";
import { FREETSA_CA_PEM, FREETSA_CA_SHA256 } from "../../../functions/_shared/tsa/freetsa_cacert.ts";
import { encodeTimeStampReq } from "../../../functions/_shared/tsa/request.ts";
import { parseReport } from "../../../functions/submit-report/handler.ts";
import { multipartBody } from "../helpers/harness.ts";
import { corpusMinimal, fixture } from "../helpers/fixtures.ts";

const enc = new TextEncoder();
const quiet = { error: () => {}, info: () => {} };

Deno.test("PSL: registrable domains under the ICANN section only", () => {
  const cases: [string, string | null][] = [
    ["example.com", "example.com"],
    ["www.example.com", "example.com"],
    ["a.b.example.co.uk", "example.co.uk"],
    ["co.uk", null],
    ["com", null],
    ["lab.example", "lab.example"], // unlisted TLD: default rule "*"
    ["city.kawasaki.jp", "city.kawasaki.jp"], // exception rule !city.kawasaki.jp
    ["foo.kawasaki.jp", null], // wildcard *.kawasaki.jp
    ["a.foo.kawasaki.jp", "a.foo.kawasaki.jp"],
    ["user.github.io", "github.io"], // PRIVATE section ignored
    ["xn--85x722f.xn--55qx5d.cn", "xn--85x722f.xn--55qx5d.cn"], // IDN suffix 公司.cn in A-labels
    ["Example.com", null],
    ["example.com.", null],
  ];
  for (const [domain, expected] of cases) assertEquals(registrableDomain(domain), expected, domain);
  assert(icannSuffixRules().normal.size > 6000);
  assert(!PSL_ICANN_TEXT.includes("===BEGIN PRIVATE DOMAINS==="));
  assertEquals(PSL_SOURCE.url, "https://publicsuffix.org/list/public_suffix_list.dat");
});

Deno.test("PSL: vendored data file and module agree", () => {
  const dat = Deno.readTextFileSync(
    new URL("../../../functions/_shared/psl/public_suffix_list_icann.dat", import.meta.url),
  );
  assertEquals(dat, PSL_ICANN_TEXT);
  const rules = parseSuffixList("// c\ncom\n*.ck\n!www.ck\n");
  assertEquals(registrableDomain("www.ck", rules), "www.ck");
  assertEquals(registrableDomain("a.b.ck", rules), "a.b.ck");
  assertEquals(registrableDomain("b.ck", rules), null);
});

Deno.test("qualifying associations: registrable domains and supported provider accounts", () => {
  assert(isQualifyingAccount({ type: "domain", id: "example.org" }));
  assert(isQualifyingAccount({ type: "domain", id: "lab.example" }));
  assert(!isQualifyingAccount({ type: "domain", id: "sub.example.org" }));
  assert(!isQualifyingAccount({ type: "domain", id: "co.uk" }));
  assert(isQualifyingAccount({ type: "github", id: "example" }));
  assert(isQualifyingAccount({ type: "huggingface", id: "Example" }));
  assert(!isQualifyingAccount({ type: "other", id: "example" }));
});

Deno.test("personal ChatGPT Sites claims qualify only for publications from the exact verified host", () => {
  const site = "sci.researcher.chatgpt.site";
  const account = { type: "domain", id: site };
  assert(isQualifyingPublicationAccount(account, new Set([site])));
  assert(!isQualifyingAccount(account));
  assert(!isQualifyingPublicationAccount(account, new Set(["elsewhere.example"])));
  for (
    const id of [
      "researcher.chatgpt.site",
      "other.researcher.chatgpt.site",
      "sci.chatgpt.site",
      "sci.researcher.chatgpt.site.example",
    ]
  ) {
    assert(!isQualifyingPublicationAccount({ type: "domain", id }, new Set([id])));
  }
});

Deno.test("multipart: exact bytes, duplicates, unknown, missing, size", () => {
  const rules = { a: { required: true, maxBytes: 8 }, b: { required: false, maxBytes: 4 } };
  const binary = new Uint8Array([0, 13, 10, 255, 45, 45]);
  const ok = multipartBody([["a", binary]]);
  assertEquals(parseMultipart(ok.body, ok.contentType, rules).get("a"), binary);
  const status = (parts: [string, Uint8Array | string][]) => {
    const m = multipartBody(parts);
    try {
      parseMultipart(m.body, m.contentType, rules);
      return 0;
    } catch (e) {
      return (e as ApiError).status;
    }
  };
  assertEquals(status([["a", "x"], ["a", "y"]]), 400);
  assertEquals(status([["a", "x"], ["c", "y"]]), 400);
  assertEquals(status([["b", "y"]]), 400);
  assertEquals(status([["a", "123456789"]]), 413);
  assertThrows(() => parseMultipart(ok.body, "application/json", rules), ApiError);
  assertThrows(() => parseMultipart(enc.encode("garbage"), ok.contentType, rules), ApiError);
});

Deno.test("http: secrets, client IP, strict JSON, body limits, error envelope", async () => {
  assert(await constantTimeEqual("abc", "abc"));
  assert(!(await constantTimeEqual("abc", "abd")));
  assert(!(await constantTimeEqual("abc", "abcd")));
  const req = (headers: Record<string, string>) => new Request("http://x/", { method: "POST", headers });
  await requireSecret(req({ "x-s": "k" }), "x-s", "k");
  assertEquals((await assertRejects(() => requireSecret(req({ "x-s": "no" }), "x-s", "k"), ApiError)).status, 401);
  assertEquals((await assertRejects(() => requireSecret(req({}), "x-s", undefined), ApiError)).status, 503);
  assertEquals(clientIp(req({ "x-sciscape-client-ip": "2001:db8::1", "x-forwarded-for": "1.1.1.1" })), "2001:db8::1");
  assertThrows(() => clientIp(req({ "x-forwarded-for": "1.1.1.1" })), ApiError);
  assertThrows(() => clientIp(req({ "x-sciscape-client-ip": "1.2.3.4, 5.6.7.8" })), ApiError);
  assertEquals(parseStrictObject(enc.encode('{"a":1}'), ["a"]).size, 1);
  for (const bad of ['{"a":1,"a":2}', '{"b":1}', "[1]", '{"a":"\\ud800"}', "﻿{}"]) {
    assertEquals(assertThrows(() => parseStrictObject(enc.encode(bad), ["a"]), ApiError).status, 400, bad);
  }
  const big = new Request("http://x/", { method: "POST", body: "x".repeat(100) });
  assertEquals((await assertRejects(() => readBody(big, 10), ApiError)).status, 413);
  const r = errorResponse(new ApiError(429, "rate_limited", "slow down", true, { retryAfterSeconds: 2 }));
  assertEquals(r.status, 429);
  assertEquals(r.headers.get("retry-after"), "2");
  assertEquals(r.headers.get("access-control-allow-origin"), "*");
  assertEquals(await r.json(), { error: { code: "rate_limited", message: "slow down", retryable: true } });
  const h = serveJson(() => Promise.reject(new Error("secret SQL detail")), quiet);
  const res = await h(new Request("http://x/", { method: "POST" }));
  assertEquals(res.status, 500);
  assert(!(await res.text()).includes("secret"));
  assertEquals((await h(new Request("http://x/", { method: "OPTIONS" }))).status, 204);
  assertEquals((await h(new Request("http://x/", { method: "GET" }))).status, 405);
});

Deno.test("db: argument serialization, refusal mapping, error mapping", () => {
  assertEquals(serializeArg(sqlArg.bytea(new Uint8Array([0, 255]))), "\\x00ff");
  assertEquals(serializeArg(sqlArg.textArray(['a"b', "c\\d", null])), '{"a\\"b","c\\\\d",NULL}');
  assertEquals(serializeArg(sqlArg.bigintArray([])), "{}");
  assertEquals(serializeArg(sqlArg.jsonb({ a: 1 })), '{"a":1}');
  assertEquals(serializeArg(sqlArg.text(null)), null);
  const refusal = {
    ok: false,
    http_status: 403,
    reason: "key_blocked",
    error: { code: "policy_refused", message: "Signing key is blocked", retryable: false },
  };
  assert(isRefusal(refusal));
  assert(!isRefusal({ ok: true }));
  const e = refusalError(refusal as never);
  assertEquals([e.status, e.code, e.extra.reason], [403, "policy_refused", "key_blocked"]);
  assertEquals(mapDbError({ code: "22023" }, "f", quiet).status, 500);
  assertEquals(mapDbError({ code: "40P01" }, "f", quiet).status, 503);
  assertEquals(mapDbError(new Error("ECONNREFUSED"), "f", quiet).status, 503);
});

Deno.test("report parsing", () => {
  const id = "a".repeat(64);
  const p = (o: unknown) => parseReport(enc.encode(JSON.stringify(o)));
  assertEquals(p({ id, kind: "content", reason: "Spam" }).descriptor, null);
  assertEquals(
    p({ id, kind: "mirror_failure", descriptor: "https://a.test/d.json", reason: "fetch_failed" }).kind,
    "mirror_failure",
  );
  for (
    const bad of [
      { id, kind: "content", reason: " " },
      { id, kind: "content", reason: "x".repeat(2001) },
      { id, kind: "content", descriptor: "https://a.test/", reason: "x" },
      { id, kind: "mirror_failure", reason: "fetch_failed" },
      { id, kind: "mirror_failure", descriptor: "https://a.test/", reason: "Fetch Failed" },
      { id, kind: "other", reason: "x" },
      { id: "sha256:" + id, kind: "content", reason: "x" },
      { id, kind: "content", reason: "x", attachment: "y" },
    ]
  ) {
    assertThrows(() => p(bad), ApiError, undefined, JSON.stringify(bad).slice(0, 80));
  }
});

Deno.test("RFC 3161 request encoding", () => {
  const digest = new Uint8Array(32).fill(7);
  const der = encodeTimeStampReq(digest);
  // SEQUENCE { INTEGER 1, SEQUENCE { AlgId(sha256, NULL), OCTET STRING(32) }, BOOLEAN TRUE }
  assertEquals(Array.from(der.slice(0, 7)), [0x30, 0x39, 0x02, 0x01, 0x01, 0x30, 0x31]);
  assertEquals(der.length, 0x3b);
  assertEquals(Array.from(der.slice(-3)), [0x01, 0x01, 0xff]);
  assertEquals(der.slice(-35, -3), digest);
  const withNonce = encodeTimeStampReq(digest, { nonce: new Uint8Array([0x80, 1]), certReq: false });
  assertEquals(Array.from(withNonce.slice(-5)), [0x02, 0x03, 0x00, 0x80, 0x01]);
  assertThrows(() => encodeTimeStampReq(new Uint8Array(20)));
});

Deno.test("FreeTSA trust anchor: pinned bytes and a real FreeTSA token", async () => {
  const pem = Deno.readFileSync(new URL("../../../functions/_shared/tsa/freetsa-cacert.pem", import.meta.url));
  assertEquals(sha256Hex(pem), FREETSA_CA_SHA256);
  assertEquals(sha256Hex(enc.encode(FREETSA_CA_PEM)), FREETSA_CA_SHA256);
  const config = loadConfig({ get: () => undefined });
  assertEquals(config.timestampTrust.trustAnchors.length, 2);
  assertEquals(config.timestampTrust.revocationPolicy, "crl_if_available");
  const result = await verifyTimestampFile(fixture("freetsa-response.tsr"), new Uint8Array(64).fill(1), {
    trustAnchors: config.timestampTrust.trustAnchors,
    revocationPolicy: config.timestampTrust.revocationPolicy,
  });
  assertEquals(result.proofs[0].result, "verified");
  assertEquals(splitPem("junk").length, 0);
});

Deno.test("Open TSA proof requires the configured chain and matches the request imprint", async () => {
  const { timestampTrust } = loadConfig({ get: () => undefined });
  const { signature } = corpusMinimal();
  const response = fixture("open-tsa-response.tsr");
  const trust = { ...timestampTrust, verificationTime: new Date("2026-12-09T06:10:00Z") };
  assertEquals((await verifyTimestampFile(response, signature, trust)).outcome, "valid");
  assertEquals((await verifyTimestampFile(response, Uint8Array.of(0), trust)).outcome, "invalid");
  assertEquals((await verifyTimestampFile(response, signature, { ...trust, intermediates: [] })).outcome, "untrusted");
});

Deno.test("explicit trust anchors replace the default timestamp CA configuration", () => {
  const config = loadConfig({
    get: (name) => name === "SCISCAPE_TIMESTAMP_TRUST_ANCHORS" ? FREETSA_CA_PEM : undefined,
  });
  assertEquals(config.timestampTrust.trustAnchors, splitPem(FREETSA_CA_PEM));
  assertEquals(config.timestampTrust.intermediates, []);
});

Deno.test("domain claim redirects stay on HTTPS, between apex and www, on the same path", () => {
  const from = new URL("https://example.com/.well-known/sci/keys/x.json");
  const ok = (to: string) => isSameSiteClaimRedirect(from, new URL(to), "example.com");
  assert(ok("https://www.example.com/.well-known/sci/keys/x.json"));
  assert(ok("https://example.com/.well-known/sci/keys/x.json"));
  assert(ok("https://WWW.EXAMPLE.com/.well-known/sci/keys/x.json"));
  assert(!ok("https://blog.example.com/.well-known/sci/keys/x.json"));
  assert(!ok("https://www.www.example.com/.well-known/sci/keys/x.json"));
  assert(!ok("https://wwwexample.com/.well-known/sci/keys/x.json"));
  assert(!ok("https://example.com.evil.test/.well-known/sci/keys/x.json"));
  assert(!ok("https://user.github.io/.well-known/sci/keys/x.json"));
  assert(!ok("http://www.example.com/.well-known/sci/keys/x.json"));
  assert(!ok("https://www.example.com:8443/.well-known/sci/keys/x.json"));
  assert(!ok("https://u:p@www.example.com/.well-known/sci/keys/x.json"));
  assert(!ok("https://www.example.com/uploads/x.json"));
  assert(!ok("https://www.example.com/.well-known/sci/keys/x.json?v=1"));
});
