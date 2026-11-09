/*! @sci/core 0.1.0 — SCI protocol 0.1 library. Apache-2.0. Inlines @noble/curves@2.4.0, @noble/hashes@2.4.0 (MIT, (c) Paul Miller). */

// src/budget.ts
var DEFAULT_BUDGET = Object.freeze({
  maxTotalBytes: 4 * 1024 * 1024 * 1024,
  maxManifestBytes: 16 * 1024 * 1024,
  maxMetadataBytes: 16 * 1024 * 1024,
  maxTextBytes: 64 * 1024 * 1024,
  maxJsonBytes: 1024 * 1024,
  maxJsonDepth: 128,
  maxEntries: 65535,
  maxTimestampBytes: 4 * 1024 * 1024,
  maxTimestampProofs: 64,
  maxCertificates: 16,
  chunkBytes: 1024 * 1024
});
function resolveBudget(partial) {
  return partial ? { ...DEFAULT_BUDGET, ...partial } : DEFAULT_BUDGET;
}

// src/errors.ts
var SciError = class extends Error {
  issue;
  constructor(issue) {
    super(issue.message);
    this.name = "SciError";
    this.issue = issue;
  }
  get outcome() {
    return this.issue.outcome;
  }
};
function render(observed) {
  if (observed === void 0) return void 0;
  let text;
  if (typeof observed === "string") text = JSON.stringify(observed);
  else if (typeof observed === "number" || typeof observed === "boolean" || typeof observed === "bigint") text = String(observed);
  else if (observed === null) text = "null";
  else if (observed instanceof Uint8Array) text = `${observed.length} bytes`;
  else if (Array.isArray(observed)) text = `array(${observed.length})`;
  else text = typeof observed;
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}
function makeIssue(outcome, code, requirement, message, extra = {}) {
  const observed = render(extra.observed);
  return {
    code,
    outcome,
    requirement,
    message,
    ...extra.path !== void 0 ? { path: extra.path } : {},
    ...observed !== void 0 ? { observed } : {}
  };
}
function fail(code, requirement, message, extra) {
  throw new SciError(makeIssue("invalid", code, requirement, message, extra));
}
function unsupported(code, requirement, message, extra) {
  throw new SciError(makeIssue("unsupported", code, requirement, message, extra));
}
function incomplete(code, requirement, message, extra) {
  throw new SciError(makeIssue("incomplete", code, requirement, message, extra));
}
function check(condition, code, requirement, message, extra) {
  if (!condition) fail(code, requirement, message, extra);
}
function toIssue(error) {
  if (error instanceof SciError) return error.issue;
  const message = error instanceof Error ? error.message : String(error);
  return makeIssue("invalid", "internal.unexpected", "\xA76", `Unexpected verification error: ${message}`);
}
function capture(fn) {
  try {
    return { outcome: "valid", value: fn(), issues: [] };
  } catch (error) {
    const issue = toIssue(error);
    return { outcome: issue.outcome, issues: [issue] };
  }
}
async function captureAsync(fn) {
  try {
    return { outcome: "valid", value: await fn(), issues: [] };
  } catch (error) {
    const issue = toIssue(error);
    return { outcome: issue.outcome, issues: [issue] };
  }
}
function unwrap(result) {
  if (result.outcome === "valid") return result.value;
  const issue = result.issues[0] ?? makeIssue(result.outcome, "internal.no_issue", "\xA76", "Check did not succeed");
  throw new SciError(issue);
}

// src/bytes.ts
var HEX = "0123456789abcdef";
function toHex(bytes) {
  let out = "";
  for (const b of bytes) out += (HEX[b >> 4] ?? "") + (HEX[b & 15] ?? "");
  return out;
}
function fromHex(text) {
  if (text.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(text)) return null;
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(text.slice(2 * i, 2 * i + 2), 16);
  return out;
}
function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}
function asciiBytes(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 127) throw new RangeError("non-ASCII text");
    out[i] = c;
  }
  return out;
}
function utf8Encode(text) {
  return new TextEncoder().encode(text);
}
function utf8DecodeStrict(bytes, requirement, path) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return fail("text.invalid_utf8", requirement, "Text is not valid UTF-8", { path });
  }
}
var B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
var B64URL_INDEX = Object.fromEntries([...B64URL].map((c, i) => [c, i]));
function base64UrlDecodeStrict(text) {
  if (text.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor(text.length * 3 / 4));
  let acc = 0;
  let bits = 0;
  let o = 0;
  for (const c of text) {
    const v = B64URL_INDEX[c];
    if (v === void 0) return null;
    acc = acc << 6 | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = acc >> bits & 255;
    }
  }
  if (bits > 0 && (acc & (1 << bits) - 1) !== 0) return null;
  return out.subarray(0, o);
}
function base64UrlEncode(bytes) {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] ?? 0) << 16 | (bytes[i + 1] ?? 0) << 8 | (bytes[i + 2] ?? 0);
    out += (B64URL[n >> 18 & 63] ?? "") + (B64URL[n >> 12 & 63] ?? "") + (B64URL[n >> 6 & 63] ?? "") + (B64URL[n & 63] ?? "");
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = (bytes[i] ?? 0) << 16;
    out += (B64URL[n >> 18 & 63] ?? "") + (B64URL[n >> 12 & 63] ?? "");
  } else if (rest === 2) {
    const n = (bytes[i] ?? 0) << 16 | (bytes[i + 1] ?? 0) << 8;
    out += (B64URL[n >> 18 & 63] ?? "") + (B64URL[n >> 12 & 63] ?? "") + (B64URL[n >> 6 & 63] ?? "");
  }
  return out;
}
function base64DecodeStandard(text) {
  const clean2 = text.replace(/[\r\n\t ]/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean2) || clean2.length % 4 !== 0) {
    throw new RangeError("invalid base64");
  }
  const bin = atob(clean2);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function u16le(b, o) {
  return (b[o] ?? 0) | (b[o + 1] ?? 0) << 8;
}
function u32le(b, o) {
  return ((b[o] ?? 0) | (b[o + 1] ?? 0) << 8 | (b[o + 2] ?? 0) << 16 | (b[o + 3] ?? 0) << 24) >>> 0;
}

// node_modules/@noble/hashes/_u64.js
var U32_MASK64 = /* @__PURE__ */ (() => BigInt(2 ** 32 - 1))();
var _32n = /* @__PURE__ */ BigInt(32);
function fromBig(n, le2 = false) {
  if (le2)
    return { h: Number(n & U32_MASK64), l: Number(n >> _32n & U32_MASK64) };
  return { h: Number(n >> _32n & U32_MASK64) | 0, l: Number(n & U32_MASK64) | 0 };
}
function split(lst, le2 = false) {
  const len = lst.length;
  let Ah = new Uint32Array(len);
  let Al = new Uint32Array(len);
  for (let i = 0; i < len; i++) {
    const { h, l } = fromBig(lst[i], le2);
    [Ah[i], Al[i]] = [h, l];
  }
  return [Ah, Al];
}
var fromNumH = (n) => n / 2 ** 32 | 0;
var fromNumL = (n) => n >>> 0;
function setU64FromNum(view, byteOffset, n, isLE) {
  const h = fromNumH(n);
  const l = fromNumL(n);
  view.setUint32(byteOffset, isLE ? l : h, isLE);
  view.setUint32(byteOffset + 4, isLE ? h : l, isLE);
}
var shrSH = (h, _l, s) => h >>> s;
var shrSL = (h, l, s) => h << 32 - s | l >>> s;
var rotrSH = (h, l, s) => h >>> s | l << 32 - s;
var rotrSL = (h, l, s) => h << 32 - s | l >>> s;
var rotrBH = (h, l, s) => h << 64 - s | l >>> s - 32;
var rotrBL = (h, l, s) => h >>> s - 32 | l << 64 - s;
function add(Ah, Al, Bh, Bl) {
  const l = (Al >>> 0) + (Bl >>> 0);
  return { h: Ah + Bh + (l / 2 ** 32 | 0) | 0, l: l | 0 };
}
var add3L = (Al, Bl, Cl) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0);
var add3H = (low, Ah, Bh, Ch) => Ah + Bh + Ch + (low / 2 ** 32 | 0) | 0;
var add4L = (Al, Bl, Cl, Dl) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0) + (Dl >>> 0);
var add4H = (low, Ah, Bh, Ch, Dh) => Ah + Bh + Ch + Dh + (low / 2 ** 32 | 0) | 0;
var add5L = (Al, Bl, Cl, Dl, El) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0) + (Dl >>> 0) + (El >>> 0);
var add5H = (low, Ah, Bh, Ch, Dh, Eh) => Ah + Bh + Ch + Dh + Eh + (low / 2 ** 32 | 0) | 0;

// node_modules/@noble/hashes/utils.js
function isBytes(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array" && "BYTES_PER_ELEMENT" in a && a.BYTES_PER_ELEMENT === 1;
}
var atitle = (title) => title ? `"${title}" ` : "";
function anumber(n, title = "") {
  if (typeof n !== "number")
    throw new TypeError(atitle(title) + "expected number, got " + typeof n);
  if (!Number.isSafeInteger(n) || n < 0)
    throw new RangeError(atitle(title) + "expected integer >= 0, got " + n);
  return n;
}
function abytes(value, length, title = "") {
  if (isBytes(value) && (length === void 0 || value.length === length))
    return value;
  if (length !== void 0)
    anumber(length, "length");
  const bytes = isBytes(value);
  const ofLen = length !== void 0 ? ` of length ${length}` : "";
  const got = bytes ? `length=${value.length}` : `type=${typeof value}`;
  const message = atitle(title) + "expected Uint8Array" + ofLen + ", got " + got;
  if (!bytes)
    throw new TypeError(message);
  throw new RangeError(message);
}
function ahash(h) {
  if (typeof h !== "function" || typeof h.create !== "function")
    throw new TypeError("expected hash wrapped by utils.createHasher");
  anumber(h.outputLen);
  anumber(h.blockLen);
  if (h.outputLen < 1 || h.blockLen < 1)
    throw new Error("hash blockLen / outputLen must be >= 1");
}
var aobject = (value, label) => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError((label === "object" ? "" : `"${label}" `) + "expected object, got type=" + typeof value);
};
var aopts = (value, label) => {
  aobject(value, label);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null)
    throw new TypeError(`"${label}" expected plain object`);
  if (Object.hasOwn(value, "__proto__"))
    throw new TypeError(`"${label}.__proto__" is not allowed`);
};
function aexists(instance, checkFinished = true) {
  if (instance.destroyed)
    throw new Error("hash was destroyed");
  if (checkFinished && instance.finished)
    throw new Error("digest() was already called");
}
function aoutput(out, instance) {
  abytes(out, void 0, "output");
  const min = instance.outputLen;
  if (!(out.length >= min)) {
    throw new RangeError('"output" expected length >= ' + min);
  }
}
function clean(...arrays) {
  for (let i = 0; i < arrays.length; i++) {
    arrays[i].fill(0);
  }
}
function createView(arr2) {
  return new DataView(arr2.buffer, arr2.byteOffset, arr2.byteLength);
}
function rotr(word, shift) {
  return word << 32 - shift | word >>> shift;
}
function rotl(word, shift) {
  return word << shift | word >>> 32 - shift >>> 0;
}
var hasHexBuiltin = /* @__PURE__ */ (() => (
  // @ts-ignore
  typeof Uint8Array.from([]).toHex === "function" && typeof Uint8Array.fromHex === "function"
))();
var hexes = /* @__PURE__ */ Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
function bytesToHex(bytes) {
  abytes(bytes);
  if (hasHexBuiltin)
    return bytes.toHex();
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += hexes[bytes[i]];
  }
  return hex;
}
function asciiToBase16(ch) {
  return ch >= 48 && ch <= 57 ? ch - 48 : ch >= 65 && ch <= 70 ? ch - (65 - 10) : ch >= 97 && ch <= 102 ? ch - (97 - 10) : void 0;
}
function hexToBytes(hex) {
  if (typeof hex !== "string")
    throw new TypeError("hex string expected, got " + typeof hex);
  if (hasHexBuiltin) {
    try {
      return Uint8Array.fromHex(hex);
    } catch (error) {
      if (error instanceof SyntaxError)
        throw new RangeError(error.message);
      throw error;
    }
  }
  const hl = hex.length;
  const al = hl / 2;
  if (hl % 2)
    throw new RangeError("hex string expected, got unpadded hex of length " + hl);
  const array = new Uint8Array(al);
  for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
    const n1 = asciiToBase16(hex.charCodeAt(hi));
    const n2 = asciiToBase16(hex.charCodeAt(hi + 1));
    if (n1 === void 0 || n2 === void 0) {
      const char = hex[hi] + hex[hi + 1];
      throw new RangeError('hex string expected, got non-hex character "' + char + '" at index ' + hi);
    }
    array[ai] = n1 * 16 + n2;
  }
  return array;
}
function concatBytes(...arrays) {
  let sum = 0;
  for (let i = 0; i < arrays.length; i++) {
    const a = arrays[i];
    abytes(a);
    sum += a.length;
  }
  const res = new Uint8Array(sum);
  for (let i = 0, pad = 0; i < arrays.length; i++) {
    const a = arrays[i];
    res.set(a, pad);
    pad += a.length;
  }
  return res;
}
function checkOpts(defaults, opts, title = "opts") {
  aopts(defaults, "defaults");
  if (opts !== void 0)
    aopts(opts, title);
  const merged = Object.assign(/* @__PURE__ */ Object.create(null), defaults, opts);
  return merged;
}
function createHasher(hashCons, info = {}) {
  if (typeof hashCons !== "function")
    throw new TypeError('"hashCons" expected function, got type=' + typeof hashCons);
  info = checkOpts({}, info, "info");
  const hashC = (msg, opts) => hashCons(opts).update(msg).digest();
  const tmp = hashCons(void 0);
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.canXOF = tmp.canXOF;
  hashC.create = (opts) => hashCons(opts);
  Object.assign(hashC, info);
  return Object.freeze(hashC);
}
function randomBytes(bytesLength = 32) {
  anumber(bytesLength, "bytesLength");
  const cr = typeof globalThis === "object" ? globalThis.crypto : null;
  if (typeof cr?.getRandomValues !== "function")
    throw new Error("crypto.getRandomValues must be defined");
  if (bytesLength > 65536)
    throw new RangeError(`"bytesLength" expected <= 65536, got ${bytesLength}`);
  return cr.getRandomValues(new Uint8Array(bytesLength));
}
var oidNist = (suffix) => ({
  // Current NIST hashAlgs suffixes used here fit in one DER subidentifier octet.
  // Larger suffix values would need base-128 OID encoding and a different length byte.
  oid: Uint8Array.from([6, 9, 96, 134, 72, 1, 101, 3, 4, 2, suffix])
});

// node_modules/@noble/hashes/_md.js
function Chi(a, b, c) {
  return a & b ^ ~a & c;
}
function Maj(a, b, c) {
  return a & b ^ a & c ^ b & c;
}
var HashMD = class {
  blockLen;
  outputLen;
  canXOF = false;
  padOffset;
  isLE;
  // For partial updates less than block size
  buffer;
  view;
  finished = false;
  length = 0;
  pos = 0;
  destroyed = false;
  constructor(blockLen, outputLen, padOffset, isLE) {
    this.blockLen = blockLen;
    this.outputLen = outputLen;
    this.padOffset = padOffset;
    this.isLE = isLE;
    this.buffer = new Uint8Array(blockLen);
    this.view = createView(this.buffer);
  }
  update(data) {
    aexists(this);
    abytes(data);
    const { view, buffer, blockLen } = this;
    const len = data.length;
    let processed = false;
    for (let pos = 0; pos < len; ) {
      const take = Math.min(blockLen - this.pos, len - pos);
      if (take === blockLen) {
        const dataView = createView(data);
        for (; blockLen <= len - pos; pos += blockLen)
          this.process(dataView, pos);
        processed = true;
        continue;
      }
      buffer.set(pos === 0 && take === len ? data : data.subarray(pos, pos + take), this.pos);
      this.pos += take;
      pos += take;
      if (this.pos === blockLen) {
        this.process(view, 0);
        this.pos = 0;
        processed = true;
      }
    }
    this.length += data.length;
    if (processed)
      this.roundClean();
    return this;
  }
  digestInto(out) {
    aexists(this);
    aoutput(out, this);
    this.finished = true;
    const { buffer, view, blockLen, isLE } = this;
    let { pos } = this;
    buffer[pos++] = 128;
    buffer.fill(0, pos);
    if (this.padOffset > blockLen - pos) {
      this.process(view, 0);
      buffer.fill(0);
    }
    setU64FromNum(view, blockLen - 8, this.length * 8, isLE);
    this.process(view, 0);
    this.roundClean();
    const oview = out === buffer ? view : createView(out);
    const len = this.outputLen;
    const outLen = len / 4;
    const state = this.get();
    if (len % 4 || outLen > state.length)
      throw new Error("invalid outputLen");
    for (let i = 0; i < outLen; i++)
      oview.setUint32(4 * i, state[i], isLE);
  }
  digest() {
    const { buffer, outputLen } = this;
    this.digestInto(buffer);
    const res = buffer.slice(0, outputLen);
    this.destroy();
    return res;
  }
  _cloneIntoMeta(to) {
    const { buffer, length, finished, destroyed, pos } = this;
    to.destroyed = destroyed;
    to.finished = finished;
    to.length = length;
    to.pos = pos;
    if (pos)
      to.buffer.set(buffer);
    return to;
  }
  clone() {
    return this._cloneInto();
  }
};
var SHA256_IV = /* @__PURE__ */ Uint32Array.from([
  1779033703,
  3144134277,
  1013904242,
  2773480762,
  1359893119,
  2600822924,
  528734635,
  1541459225
]);
var SHA384_IV = /* @__PURE__ */ Uint32Array.from([
  3418070365,
  3238371032,
  1654270250,
  914150663,
  2438529370,
  812702999,
  355462360,
  4144912697,
  1731405415,
  4290775857,
  2394180231,
  1750603025,
  3675008525,
  1694076839,
  1203062813,
  3204075428
]);
var SHA512_IV = /* @__PURE__ */ Uint32Array.from([
  1779033703,
  4089235720,
  3144134277,
  2227873595,
  1013904242,
  4271175723,
  2773480762,
  1595750129,
  1359893119,
  2917565137,
  2600822924,
  725511199,
  528734635,
  4215389547,
  1541459225,
  327033209
]);

// node_modules/@noble/hashes/legacy.js
var SHA1_IV = /* @__PURE__ */ Uint32Array.from([
  1732584193,
  4023233417,
  2562383102,
  271733878,
  3285377520
]);
var SHA1_W = /* @__PURE__ */ new Uint32Array(80);
var _SHA1 = class extends HashMD {
  A = SHA1_IV[0] | 0;
  B = SHA1_IV[1] | 0;
  C = SHA1_IV[2] | 0;
  D = SHA1_IV[3] | 0;
  E = SHA1_IV[4] | 0;
  constructor() {
    super(64, 20, 8, false);
  }
  get() {
    const { A, B, C, D, E } = this;
    return [A, B, C, D, E];
  }
  set(A, B, C, D, E) {
    this.A = A | 0;
    this.B = B | 0;
    this.C = C | 0;
    this.D = D | 0;
    this.E = E | 0;
  }
  _cloneInto(to) {
    (to ||= new this.constructor()).set(...this.get());
    return this._cloneIntoMeta(to);
  }
  process(view, offset) {
    for (let i = 0; i < 16; i++, offset += 4)
      SHA1_W[i] = view.getUint32(offset, false);
    for (let i = 16; i < 80; i++)
      SHA1_W[i] = rotl(SHA1_W[i - 3] ^ SHA1_W[i - 8] ^ SHA1_W[i - 14] ^ SHA1_W[i - 16], 1);
    let { A, B, C, D, E } = this;
    for (let i = 0; i < 80; i++) {
      let F, K;
      if (i < 20) {
        F = Chi(B, C, D);
        K = 1518500249;
      } else if (i < 40) {
        F = B ^ C ^ D;
        K = 1859775393;
      } else if (i < 60) {
        F = Maj(B, C, D);
        K = 2400959708;
      } else {
        F = B ^ C ^ D;
        K = 3395469782;
      }
      const T = rotl(A, 5) + F + E + K + SHA1_W[i] | 0;
      E = D;
      D = C;
      C = rotl(B, 30);
      B = A;
      A = T;
    }
    A = A + this.A | 0;
    B = B + this.B | 0;
    C = C + this.C | 0;
    D = D + this.D | 0;
    E = E + this.E | 0;
    this.set(A, B, C, D, E);
  }
  roundClean() {
    clean(SHA1_W);
  }
  destroy() {
    this.destroyed = true;
    this.set(0, 0, 0, 0, 0);
    clean(this.buffer);
  }
};
var sha1 = /* @__PURE__ */ createHasher(() => new _SHA1());

// node_modules/@noble/hashes/sha2.js
var SHA256_K = /* @__PURE__ */ Uint32Array.from([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
var SHA256_W = /* @__PURE__ */ new Uint32Array(64);
var SHA2_32B = class extends HashMD {
  // We cannot use array here since array allows indexing by variable
  // which means optimizer/compiler cannot use registers.
  // Numeric initializers matter: starting the fields as `undefined` changes
  // V8's field representation and makes sha256 3x slower (measured).
  A = 0;
  B = 0;
  C = 0;
  D = 0;
  E = 0;
  F = 0;
  G = 0;
  H = 0;
  constructor(outputLen, IV) {
    super(64, outputLen, 8, false);
    this.A = IV[0] | 0;
    this.B = IV[1] | 0;
    this.C = IV[2] | 0;
    this.D = IV[3] | 0;
    this.E = IV[4] | 0;
    this.F = IV[5] | 0;
    this.G = IV[6] | 0;
    this.H = IV[7] | 0;
  }
  get() {
    const { A, B, C, D, E, F, G, H } = this;
    return [A, B, C, D, E, F, G, H];
  }
  // prettier-ignore
  set(A, B, C, D, E, F, G, H) {
    this.A = A | 0;
    this.B = B | 0;
    this.C = C | 0;
    this.D = D | 0;
    this.E = E | 0;
    this.F = F | 0;
    this.G = G | 0;
    this.H = H | 0;
  }
  _cloneInto(to) {
    (to ||= new this.constructor()).set(...this.get());
    return this._cloneIntoMeta(to);
  }
  process(view, offset) {
    for (let i = 0; i < 16; i++, offset += 4)
      SHA256_W[i] = view.getUint32(offset, false);
    for (let i = 16; i < 64; i++) {
      const W15 = SHA256_W[i - 15];
      const W2 = SHA256_W[i - 2];
      const s0 = rotr(W15, 7) ^ rotr(W15, 18) ^ W15 >>> 3;
      const s1 = rotr(W2, 17) ^ rotr(W2, 19) ^ W2 >>> 10;
      SHA256_W[i] = s1 + SHA256_W[i - 7] + s0 + SHA256_W[i - 16] | 0;
    }
    let { A, B, C, D, E, F, G, H } = this;
    for (let i = 0; i < 64; i++) {
      const sigma1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);
      const T1 = H + sigma1 + Chi(E, F, G) + SHA256_K[i] + SHA256_W[i] | 0;
      const sigma0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);
      const T2 = sigma0 + Maj(A, B, C) | 0;
      H = G;
      G = F;
      F = E;
      E = D + T1 | 0;
      D = C;
      C = B;
      B = A;
      A = T1 + T2 | 0;
    }
    A = A + this.A | 0;
    B = B + this.B | 0;
    C = C + this.C | 0;
    D = D + this.D | 0;
    E = E + this.E | 0;
    F = F + this.F | 0;
    G = G + this.G | 0;
    H = H + this.H | 0;
    this.set(A, B, C, D, E, F, G, H);
  }
  roundClean() {
    clean(SHA256_W);
  }
  destroy() {
    this.destroyed = true;
    this.set(0, 0, 0, 0, 0, 0, 0, 0);
    clean(this.buffer);
  }
};
var _SHA256 = class extends SHA2_32B {
  constructor() {
    super(32, SHA256_IV);
  }
};
var K512 = /* @__PURE__ */ (() => split([
  "0x428a2f98d728ae22",
  "0x7137449123ef65cd",
  "0xb5c0fbcfec4d3b2f",
  "0xe9b5dba58189dbbc",
  "0x3956c25bf348b538",
  "0x59f111f1b605d019",
  "0x923f82a4af194f9b",
  "0xab1c5ed5da6d8118",
  "0xd807aa98a3030242",
  "0x12835b0145706fbe",
  "0x243185be4ee4b28c",
  "0x550c7dc3d5ffb4e2",
  "0x72be5d74f27b896f",
  "0x80deb1fe3b1696b1",
  "0x9bdc06a725c71235",
  "0xc19bf174cf692694",
  "0xe49b69c19ef14ad2",
  "0xefbe4786384f25e3",
  "0x0fc19dc68b8cd5b5",
  "0x240ca1cc77ac9c65",
  "0x2de92c6f592b0275",
  "0x4a7484aa6ea6e483",
  "0x5cb0a9dcbd41fbd4",
  "0x76f988da831153b5",
  "0x983e5152ee66dfab",
  "0xa831c66d2db43210",
  "0xb00327c898fb213f",
  "0xbf597fc7beef0ee4",
  "0xc6e00bf33da88fc2",
  "0xd5a79147930aa725",
  "0x06ca6351e003826f",
  "0x142929670a0e6e70",
  "0x27b70a8546d22ffc",
  "0x2e1b21385c26c926",
  "0x4d2c6dfc5ac42aed",
  "0x53380d139d95b3df",
  "0x650a73548baf63de",
  "0x766a0abb3c77b2a8",
  "0x81c2c92e47edaee6",
  "0x92722c851482353b",
  "0xa2bfe8a14cf10364",
  "0xa81a664bbc423001",
  "0xc24b8b70d0f89791",
  "0xc76c51a30654be30",
  "0xd192e819d6ef5218",
  "0xd69906245565a910",
  "0xf40e35855771202a",
  "0x106aa07032bbd1b8",
  "0x19a4c116b8d2d0c8",
  "0x1e376c085141ab53",
  "0x2748774cdf8eeb99",
  "0x34b0bcb5e19b48a8",
  "0x391c0cb3c5c95a63",
  "0x4ed8aa4ae3418acb",
  "0x5b9cca4f7763e373",
  "0x682e6ff3d6b2b8a3",
  "0x748f82ee5defb2fc",
  "0x78a5636f43172f60",
  "0x84c87814a1f0ab72",
  "0x8cc702081a6439ec",
  "0x90befffa23631e28",
  "0xa4506cebde82bde9",
  "0xbef9a3f7b2c67915",
  "0xc67178f2e372532b",
  "0xca273eceea26619c",
  "0xd186b8c721c0c207",
  "0xeada7dd6cde0eb1e",
  "0xf57d4f7fee6ed178",
  "0x06f067aa72176fba",
  "0x0a637dc5a2c898a6",
  "0x113f9804bef90dae",
  "0x1b710b35131c471b",
  "0x28db77f523047d84",
  "0x32caab7b40c72493",
  "0x3c9ebe0a15c9bebc",
  "0x431d67c49c100d4c",
  "0x4cc5d4becb3e42b6",
  "0x597f299cfc657e2a",
  "0x5fcb6fab3ad6faec",
  "0x6c44198c4a475817"
].map((n) => BigInt(n))))();
var SHA512_Kh = /* @__PURE__ */ (() => K512[0])();
var SHA512_Kl = /* @__PURE__ */ (() => K512[1])();
var SHA512_W_H = /* @__PURE__ */ new Uint32Array(80);
var SHA512_W_L = /* @__PURE__ */ new Uint32Array(80);
var SHA2_64B = class extends HashMD {
  // We cannot use array here since array allows indexing by variable
  // which means optimizer/compiler cannot use registers.
  // h -- high 32 bits, l -- low 32 bits
  // Numeric initializers matter: starting the fields as `undefined` changes
  // V8's field representation and slows hashing down (measured on sha256).
  Ah = 0;
  Al = 0;
  Bh = 0;
  Bl = 0;
  Ch = 0;
  Cl = 0;
  Dh = 0;
  Dl = 0;
  Eh = 0;
  El = 0;
  Fh = 0;
  Fl = 0;
  Gh = 0;
  Gl = 0;
  Hh = 0;
  Hl = 0;
  constructor(outputLen, IV) {
    super(128, outputLen, 16, false);
    this.Ah = IV[0] | 0;
    this.Al = IV[1] | 0;
    this.Bh = IV[2] | 0;
    this.Bl = IV[3] | 0;
    this.Ch = IV[4] | 0;
    this.Cl = IV[5] | 0;
    this.Dh = IV[6] | 0;
    this.Dl = IV[7] | 0;
    this.Eh = IV[8] | 0;
    this.El = IV[9] | 0;
    this.Fh = IV[10] | 0;
    this.Fl = IV[11] | 0;
    this.Gh = IV[12] | 0;
    this.Gl = IV[13] | 0;
    this.Hh = IV[14] | 0;
    this.Hl = IV[15] | 0;
  }
  // prettier-ignore
  get() {
    const { Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl } = this;
    return [Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl];
  }
  // prettier-ignore
  set(Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl) {
    this.Ah = Ah | 0;
    this.Al = Al | 0;
    this.Bh = Bh | 0;
    this.Bl = Bl | 0;
    this.Ch = Ch | 0;
    this.Cl = Cl | 0;
    this.Dh = Dh | 0;
    this.Dl = Dl | 0;
    this.Eh = Eh | 0;
    this.El = El | 0;
    this.Fh = Fh | 0;
    this.Fl = Fl | 0;
    this.Gh = Gh | 0;
    this.Gl = Gl | 0;
    this.Hh = Hh | 0;
    this.Hl = Hl | 0;
  }
  _cloneInto(to) {
    (to ||= new this.constructor()).set(...this.get());
    return this._cloneIntoMeta(to);
  }
  process(view, offset) {
    for (let i = 0; i < 16; i++, offset += 4) {
      SHA512_W_H[i] = view.getUint32(offset);
      SHA512_W_L[i] = view.getUint32(offset += 4);
    }
    for (let i = 16; i < 80; i++) {
      const W15h = SHA512_W_H[i - 15] | 0;
      const W15l = SHA512_W_L[i - 15] | 0;
      const s0h = rotrSH(W15h, W15l, 1) ^ rotrSH(W15h, W15l, 8) ^ shrSH(W15h, W15l, 7);
      const s0l = rotrSL(W15h, W15l, 1) ^ rotrSL(W15h, W15l, 8) ^ shrSL(W15h, W15l, 7);
      const W2h = SHA512_W_H[i - 2] | 0;
      const W2l = SHA512_W_L[i - 2] | 0;
      const s1h = rotrSH(W2h, W2l, 19) ^ rotrBH(W2h, W2l, 61) ^ shrSH(W2h, W2l, 6);
      const s1l = rotrSL(W2h, W2l, 19) ^ rotrBL(W2h, W2l, 61) ^ shrSL(W2h, W2l, 6);
      const SUMl = add4L(s0l, s1l, SHA512_W_L[i - 7], SHA512_W_L[i - 16]);
      const SUMh = add4H(SUMl, s0h, s1h, SHA512_W_H[i - 7], SHA512_W_H[i - 16]);
      SHA512_W_H[i] = SUMh | 0;
      SHA512_W_L[i] = SUMl | 0;
    }
    let { Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl } = this;
    for (let i = 0; i < 80; i++) {
      const sigma1h = rotrSH(Eh, El, 14) ^ rotrSH(Eh, El, 18) ^ rotrBH(Eh, El, 41);
      const sigma1l = rotrSL(Eh, El, 14) ^ rotrSL(Eh, El, 18) ^ rotrBL(Eh, El, 41);
      const CHIh = Eh & Fh ^ ~Eh & Gh;
      const CHIl = El & Fl ^ ~El & Gl;
      const T1ll = add5L(Hl, sigma1l, CHIl, SHA512_Kl[i], SHA512_W_L[i]);
      const T1h = add5H(T1ll, Hh, sigma1h, CHIh, SHA512_Kh[i], SHA512_W_H[i]);
      const T1l = T1ll | 0;
      const sigma0h = rotrSH(Ah, Al, 28) ^ rotrBH(Ah, Al, 34) ^ rotrBH(Ah, Al, 39);
      const sigma0l = rotrSL(Ah, Al, 28) ^ rotrBL(Ah, Al, 34) ^ rotrBL(Ah, Al, 39);
      const MAJh = Ah & Bh ^ Ah & Ch ^ Bh & Ch;
      const MAJl = Al & Bl ^ Al & Cl ^ Bl & Cl;
      Hh = Gh | 0;
      Hl = Gl | 0;
      Gh = Fh | 0;
      Gl = Fl | 0;
      Fh = Eh | 0;
      Fl = El | 0;
      ({ h: Eh, l: El } = add(Dh | 0, Dl | 0, T1h | 0, T1l | 0));
      Dh = Ch | 0;
      Dl = Cl | 0;
      Ch = Bh | 0;
      Cl = Bl | 0;
      Bh = Ah | 0;
      Bl = Al | 0;
      const All = add3L(T1l, sigma0l, MAJl);
      Ah = add3H(All, T1h, sigma0h, MAJh);
      Al = All | 0;
    }
    ({ h: Ah, l: Al } = add(this.Ah | 0, this.Al | 0, Ah | 0, Al | 0));
    ({ h: Bh, l: Bl } = add(this.Bh | 0, this.Bl | 0, Bh | 0, Bl | 0));
    ({ h: Ch, l: Cl } = add(this.Ch | 0, this.Cl | 0, Ch | 0, Cl | 0));
    ({ h: Dh, l: Dl } = add(this.Dh | 0, this.Dl | 0, Dh | 0, Dl | 0));
    ({ h: Eh, l: El } = add(this.Eh | 0, this.El | 0, Eh | 0, El | 0));
    ({ h: Fh, l: Fl } = add(this.Fh | 0, this.Fl | 0, Fh | 0, Fl | 0));
    ({ h: Gh, l: Gl } = add(this.Gh | 0, this.Gl | 0, Gh | 0, Gl | 0));
    ({ h: Hh, l: Hl } = add(this.Hh | 0, this.Hl | 0, Hh | 0, Hl | 0));
    this.set(Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl);
  }
  roundClean() {
    clean(SHA512_W_H, SHA512_W_L);
  }
  destroy() {
    this.destroyed = true;
    clean(this.buffer);
    this.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  }
};
var _SHA512 = class extends SHA2_64B {
  constructor() {
    super(64, SHA512_IV);
  }
};
var _SHA384 = class extends SHA2_64B {
  constructor() {
    super(48, SHA384_IV);
  }
};
var sha256 = /* @__PURE__ */ createHasher(
  () => new _SHA256(),
  /* @__PURE__ */ oidNist(1)
);
var sha512 = /* @__PURE__ */ createHasher(
  () => new _SHA512(),
  /* @__PURE__ */ oidNist(3)
);
var sha384 = /* @__PURE__ */ createHasher(
  () => new _SHA384(),
  /* @__PURE__ */ oidNist(2)
);

// src/hash.ts
function sha2562(data) {
  return sha256(data);
}
function sha256Hex(data) {
  return toHex(sha256(data));
}
function sha12(data) {
  return sha1(data);
}
function sha3842(data) {
  return sha384(data);
}
function sha5122(data) {
  return sha512(data);
}
function createSha256() {
  const h = sha256.create();
  return {
    update(chunk) {
      h.update(chunk);
    },
    digest() {
      return h.digest();
    }
  };
}
var CRC_TABLE;
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
    table[n] = c >>> 0;
  }
  CRC_TABLE = table;
  return table;
}
var Crc32 = class {
  #crc = 4294967295;
  update(chunk) {
    const table = crcTable();
    let c = this.#crc;
    for (let i = 0; i < chunk.length; i++) c = (table[(c ^ (chunk[i] ?? 0)) & 255] ?? 0) ^ c >>> 8;
    this.#crc = c;
  }
  value() {
    return (this.#crc ^ 4294967295) >>> 0;
  }
};
function crc32(data) {
  const c = new Crc32();
  c.update(data);
  return c.value();
}

// node_modules/@noble/curves/utils.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
function aarray(item, title, inner = () => {
}) {
  if (!Array.isArray(item))
    throw new TypeError(`"${title}" expected array, got type=${typeof item}`);
  for (let i = 0; i < item.length; i++)
    inner(item[i], `${title}[${i}]`);
  return item;
}
var abytes2 = (value, length, title) => abytes(value, length, title);
var anumber2 = anumber;
function astring(value, title = "") {
  if (typeof value !== "string") {
    const prefix = title && `"${title}" `;
    throw new TypeError(prefix + "expected string, got type=" + typeof value);
  }
  return value;
}
function aobject2(value, title = "object") {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(title === "object" ? "expected valid options object" : `"${title}" expected object, got type=${typeof value}`);
  return value;
}
function afunction(value, title) {
  if (typeof value !== "function")
    throw new TypeError(`"${title}" is invalid: expected function, got ${typeof value}`);
  return value;
}
var bytesToHex2 = bytesToHex;
var concatBytes2 = (...arrays) => concatBytes(...arrays);
var hexToBytes2 = (hex) => hexToBytes(hex);
var isBytes2 = isBytes;
var randomBytes2 = (bytesLength) => randomBytes(bytesLength);
var _0n = /* @__PURE__ */ BigInt(0);
var _1n = /* @__PURE__ */ BigInt(1);
var atitle2 = (title) => title ? `"${title}" ` : "";
function abool(value, title = "") {
  if (typeof value !== "boolean")
    throw new TypeError(atitle2(title) + "expected boolean, got type=" + typeof value);
  return value;
}
function abignumber(n) {
  if (typeof n === "bigint") {
    if (!isPosBig(n))
      throw new RangeError("positive bigint expected, got " + n);
  } else
    anumber2(n);
  return n;
}
function asafenumber(value, title = "") {
  if (typeof value !== "number") {
    const prefix = title && `"${title}" `;
    throw new TypeError(prefix + "expected number, got type=" + typeof value);
  }
  if (!Number.isSafeInteger(value)) {
    const prefix = title && `"${title}" `;
    throw new RangeError(prefix + "expected safe integer, got " + value);
  }
}
function numberToHexUnpadded(num) {
  const hex = abignumber(num).toString(16);
  return hex.length & 1 ? "0" + hex : hex;
}
function hexToNumber(hex) {
  if (typeof hex !== "string")
    throw new TypeError("hex string expected, got " + typeof hex);
  return hex === "" ? _0n : BigInt("0x" + hex);
}
function bytesToNumberBE(bytes) {
  return hexToNumber(bytesToHex(bytes));
}
function bytesToNumberLE(bytes) {
  return hexToNumber(bytesToHex(copyBytes(abytes(bytes)).reverse()));
}
function numberToBytesBE(n, len) {
  anumber(len);
  if (len === 0)
    throw new Error("zero output length is invalid");
  n = abignumber(n);
  const expectedLen = len * 2;
  const hex = n.toString(16);
  if (hex.length > expectedLen)
    throw new RangeError("number is too large");
  return hexToBytes(hex.padStart(expectedLen, "0"));
}
function numberToBytesLE(n, len) {
  return numberToBytesBE(n, len).reverse();
}
function copyBytes(bytes) {
  return Uint8Array.from(abytes2(bytes));
}
function isPosBig(n) {
  return typeof n === "bigint" && _0n <= n;
}
function inRange(n, min, max) {
  return isPosBig(n) && isPosBig(min) && isPosBig(max) && min <= n && n < max;
}
function aInRange(title, n, min, max) {
  if (!inRange(n, min, max))
    throw new RangeError("expected valid " + title + ": " + min + " <= n < " + max + ", got " + n);
}
function bitLen(n) {
  if (n < _0n)
    throw new Error("expected non-negative bigint, got " + n);
  return n === _0n ? 0 : n.toString(2).length;
}
var bitMask = (n) => {
  asafenumber(n, "n");
  return (_1n << BigInt(n)) - _1n;
};
function createHmacDrbg(hashLen, qByteLen, hmacFn) {
  anumber(hashLen, "hashLen");
  anumber(qByteLen, "qByteLen");
  if (typeof hmacFn !== "function")
    throw new TypeError("hmacFn must be a function");
  const u8n = (len) => new Uint8Array(len);
  const NULL = Uint8Array.of();
  const byte0 = Uint8Array.of(0);
  const byte1 = Uint8Array.of(1);
  const _maxDrbgIters = 1e3;
  let v = u8n(hashLen);
  let k = u8n(hashLen);
  let i = 0;
  const reset = () => {
    v.fill(1);
    k.fill(0);
    i = 0;
  };
  const h = (...msgs) => hmacFn(k, concatBytes2(v, ...msgs));
  const reseed = (seed = NULL) => {
    k = h(byte0, seed);
    v = h();
    if (seed.length === 0)
      return;
    k = h(byte1, seed);
    v = h();
  };
  const gen = () => {
    if (i++ >= _maxDrbgIters)
      throw new Error("drbg: tried max amount of iterations");
    let len = 0;
    const out = [];
    while (len < qByteLen) {
      v = h();
      const sl = v.slice();
      out.push(sl);
      len += v.length;
    }
    return concatBytes2(...out);
  };
  const genUntil = (seed, pred) => {
    reset();
    reseed(seed);
    let res = void 0;
    while ((res = pred(gen())) === void 0)
      reseed();
    reset();
    return res;
  };
  return genUntil;
}
function validateObject(object, fields = {}, optFields = {}, title = "object") {
  aobject2(object, title);
  aobject2(fields, "fields");
  aobject2(optFields, "optFields");
  function checkField(fieldName, expectedType, isOpt) {
    const label = title === "object" ? `param "${String(fieldName)}"` : `"${title}.${String(fieldName)}"`;
    const val = object[fieldName];
    if (!Object.hasOwn(object, fieldName) && (isOpt ? val !== void 0 : expectedType !== "function")) {
      throw new TypeError(`${label} is invalid: expected own property`);
    }
    if (isOpt && val === void 0)
      return;
    const current = typeof val;
    if (current !== expectedType || val === null)
      throw new TypeError(`${label} is invalid: expected ${expectedType}, got ${current}`);
  }
  const iter = (f, isOpt) => Object.entries(f).forEach(([k, v]) => checkField(k, v, isOpt));
  iter(fields, false);
  iter(optFields, true);
}

// node_modules/@noble/curves/abstract/modular.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var _0n2 = /* @__PURE__ */ BigInt(0);
var _1n2 = /* @__PURE__ */ BigInt(1);
var _2n = /* @__PURE__ */ BigInt(2);
var _3n = /* @__PURE__ */ BigInt(3);
var _4n = /* @__PURE__ */ BigInt(4);
var _5n = /* @__PURE__ */ BigInt(5);
var _7n = /* @__PURE__ */ BigInt(7);
var _8n = /* @__PURE__ */ BigInt(8);
var _9n = /* @__PURE__ */ BigInt(9);
var _15n = /* @__PURE__ */ BigInt(15);
var _16n = /* @__PURE__ */ BigInt(16);
var POW_WINDOWED_MIN = /* @__PURE__ */ BigInt("0x10000000000000000");
function mod(a, b) {
  if (b <= _0n2)
    throw new Error("mod: expected positive modulus, got " + b);
  const result = a % b;
  return result >= _0n2 ? result : b + result;
}
function pow(num, power, modulo) {
  if (modulo <= _1n2)
    throw new Error("pow: expected modulus > 1, got " + modulo);
  if (typeof power !== "bigint")
    throw new TypeError("invalid exponent: expected bigint, got " + typeof power);
  if (power < _0n2)
    throw new Error("invalid exponent, negatives unsupported");
  if (power === _0n2)
    return _1n2;
  if (power === _1n2)
    return num;
  let d = num % modulo;
  if (d < _0n2)
    d += modulo;
  if (power < POW_WINDOWED_MIN) {
    let p2 = _1n2;
    while (power > _0n2) {
      if (power & _1n2)
        p2 = p2 * d % modulo;
      d = d * d % modulo;
      power >>= _1n2;
    }
    return p2;
  }
  const digits = [];
  while (power > _0n2) {
    digits.push(Number(power & _15n));
    power >>= _4n;
  }
  const table = new Array(16);
  table[0] = _1n2;
  table[1] = d;
  for (let i = 2; i < 16; i++)
    table[i] = table[i - 1] * d % modulo;
  let p = table[digits[digits.length - 1]];
  for (let w = digits.length - 2; w >= 0; w--) {
    p = p * p % modulo;
    p = p * p % modulo;
    p = p * p % modulo;
    p = p * p % modulo;
    const digit = digits[w];
    if (digit !== 0)
      p = p * table[digit] % modulo;
  }
  return p;
}
function pow2(x, power, modulo) {
  if (modulo <= _1n2)
    throw new Error("pow2: expected modulus > 1, got " + modulo);
  if (power < _0n2)
    throw new Error("pow2: expected non-negative exponent, got " + power);
  let res = x;
  while (power-- > _0n2) {
    res *= res;
    res %= modulo;
  }
  return res;
}
function invert(number, modulo) {
  if (number === _0n2)
    throw new Error("invert: expected non-zero number");
  if (modulo <= _1n2)
    throw new Error("invert: expected modulus > 1, got " + modulo);
  let a = mod(number, modulo);
  let b = modulo;
  let x = _0n2, u = _1n2;
  while (a !== _0n2) {
    const q = b / a;
    const r = b - a * q;
    const m = x - u * q;
    b = a, a = r, x = u, u = m;
  }
  const gcd = b;
  if (gcd !== _1n2)
    throw new Error("invert: does not exist");
  return mod(x, modulo);
}
function invertCt(a, prime) {
  if (prime <= _1n2)
    throw new Error("invertCt: expected prime modulus > 1, got " + prime);
  const an = mod(a, prime);
  if (an === _0n2)
    throw new Error("invertCt: expected non-zero number");
  const inverse = pow(an, prime - _2n, prime);
  if (mod(an * inverse, prime) !== _1n2)
    throw new Error("invertCt: does not exist");
  return inverse;
}
function assertIsSquare(Fp2, root, n) {
  const F = Fp2;
  if (!F.eql(F.sqr(root), n))
    throw new Error("Cannot find square root");
}
function aoddModulus(order, fnName) {
  if ((order & _1n2) === _0n2)
    throw new Error(fnName + ": expected odd modulus, got " + order);
}
function sqrt3mod4(Fp2, n) {
  const F = Fp2;
  const p1div4 = (F.ORDER + _1n2) / _4n;
  const root = F.pow(n, p1div4);
  assertIsSquare(F, root, n);
  return root;
}
function sqrt5mod8(Fp2, n) {
  const F = Fp2;
  const p5div8 = (F.ORDER - _5n) / _8n;
  const n2 = F.mul(n, _2n);
  const v = F.pow(n2, p5div8);
  const nv = F.mul(n, v);
  const i = F.mul(F.mul(nv, _2n), v);
  const root = F.mul(nv, F.sub(i, F.ONE));
  assertIsSquare(F, root, n);
  return root;
}
function sqrt9mod16(P) {
  const Fp_ = Field(P);
  const tn = tonelliShanks(P);
  const c1 = tn(Fp_, Fp_.neg(Fp_.ONE));
  const c2 = tn(Fp_, c1);
  const c3 = tn(Fp_, Fp_.neg(c1));
  const c4 = (P + _7n) / _16n;
  return ((Fp2, n) => {
    const F = Fp2;
    let tv1 = F.pow(n, c4);
    let tv2 = F.mul(tv1, c1);
    const tv3 = F.mul(tv1, c2);
    const tv4 = F.mul(tv1, c3);
    const e1 = F.eql(F.sqr(tv2), n);
    const e2 = F.eql(F.sqr(tv3), n);
    tv1 = F.cmov(tv1, tv2, e1);
    tv2 = F.cmov(tv4, tv3, e2);
    const e3 = F.eql(F.sqr(tv2), n);
    const root = F.cmov(tv1, tv2, e3);
    assertIsSquare(F, root, n);
    return root;
  });
}
function tonelliShanks(P) {
  if (P < _3n)
    throw new Error("sqrt is not defined for small field");
  aoddModulus(P, "tonelliShanks");
  let Q = P - _1n2;
  let S = 0;
  while (Q % _2n === _0n2) {
    Q /= _2n;
    S++;
  }
  let Z = _2n;
  const _Fp = Field(P);
  while (FpLegendre(_Fp, Z) === 1) {
    if (Z++ > 1e3)
      throw new Error("Cannot find square root: probably non-prime P");
  }
  if (S === 1)
    return sqrt3mod4;
  let cc = _Fp.pow(Z, Q);
  const Q1div2 = (Q + _1n2) / _2n;
  return function tonelliSlow(Fp2, n) {
    const F = Fp2;
    if (F.is0(n))
      return n;
    if (FpLegendre(F, n) !== 1)
      throw new Error("Cannot find square root");
    let M = S;
    let c = F.mul(F.ONE, cc);
    let t = F.pow(n, Q);
    let R = F.pow(n, Q1div2);
    while (!F.eql(t, F.ONE)) {
      if (F.is0(t))
        throw new Error("Cannot find square root: probably non-prime P");
      let i = 1;
      let t_tmp = F.sqr(t);
      while (!F.eql(t_tmp, F.ONE)) {
        i++;
        t_tmp = F.sqr(t_tmp);
        if (i === M)
          throw new Error("Cannot find square root");
      }
      const exponent = _1n2 << BigInt(M - i - 1);
      const b = F.pow(c, exponent);
      M = i;
      c = F.sqr(b);
      t = F.mul(t, c);
      R = F.mul(R, b);
    }
    return R;
  };
}
function FpSqrt(P) {
  aoddModulus(P, "Fp.sqrt");
  if (P % _4n === _3n)
    return sqrt3mod4;
  if (P % _8n === _5n)
    return sqrt5mod8;
  if (P % _16n === _9n)
    return sqrt9mod16(P);
  return tonelliShanks(P);
}
var isNegativeLE = (num, modulo) => (mod(num, modulo) & _1n2) === _1n2;
var FIELD_FIELDS = [
  "create",
  "isValid",
  "is0",
  "neg",
  "inv",
  "sqrt",
  "sqr",
  "eql",
  "add",
  "sub",
  "mul",
  "pow",
  "div",
  "addN",
  "subN",
  "mulN",
  "sqrN"
];
function validateField(field) {
  aobject2(field, "field");
  if (typeof field.ORDER !== "bigint")
    throw new TypeError('param "ORDER" is invalid: expected bigint, got ' + typeof field.ORDER);
  asafenumber(field.BYTES, "BYTES");
  asafenumber(field.BITS, "BITS");
  for (const name of FIELD_FIELDS)
    afunction(field[name], "field." + name);
  if (field.BYTES < 1 || field.BITS < 1)
    throw new Error("invalid field: expected BYTES/BITS > 0");
  if (field.ORDER <= _1n2)
    throw new Error("invalid field: expected ORDER > 1, got " + field.ORDER);
  return field;
}
function FpInvertBatch(Fp2, nums, passZero = false) {
  validateField(Fp2);
  aarray(nums, "nums");
  abool(passZero, "passZero");
  const F = Fp2;
  const inverted = new Array(nums.length).fill(passZero ? F.ZERO : void 0);
  const multipliedAcc = nums.reduce((acc, num, i) => {
    if (F.is0(num))
      return acc;
    inverted[i] = acc;
    return F.mul(acc, num);
  }, F.ONE);
  const invertedAcc = F.inv(multipliedAcc);
  nums.reduceRight((acc, num, i) => {
    if (F.is0(num))
      return acc;
    inverted[i] = F.mul(acc, inverted[i]);
    return F.mul(acc, num);
  }, invertedAcc);
  return inverted;
}
function FpLegendre(Fp2, n) {
  validateField(Fp2);
  const F = Fp2;
  aoddModulus(F.ORDER, "FpLegendre");
  const p1mod2 = (F.ORDER - _1n2) / _2n;
  const powered = F.pow(n, p1mod2);
  const yes = F.eql(powered, F.ONE);
  const zero = F.eql(powered, F.ZERO);
  const no = F.eql(powered, F.neg(F.ONE));
  if (!yes && !zero && !no)
    throw new Error("invalid Legendre symbol result");
  return yes ? 1 : zero ? 0 : -1;
}
function nLength(n, nBitLength) {
  if (nBitLength !== void 0)
    anumber2(nBitLength);
  if (n <= _0n2)
    throw new Error("invalid n length: expected positive n, got " + n);
  if (nBitLength !== void 0 && nBitLength < 1)
    throw new Error("invalid n length: expected positive bit length, got " + nBitLength);
  const bits = bitLen(n);
  if (nBitLength !== void 0 && nBitLength < bits)
    throw new Error(`invalid n length: expected nBitLength (${nBitLength}) >= bitLen(n) (${bits})`);
  const _nBitLength = nBitLength !== void 0 ? nBitLength : bits;
  const nByteLength = Math.ceil(_nBitLength / 8);
  return { nBitLength: _nBitLength, nByteLength };
}
var FIELD_SQRT = /* @__PURE__ */ new WeakMap();
var _Field = class {
  ORDER;
  BITS;
  BYTES;
  isLE;
  ZERO = _0n2;
  ONE = _1n2;
  _lengths;
  _mod;
  constructor(ORDER, opts = {}) {
    if (ORDER <= _1n2)
      throw new Error("invalid field: expected ORDER > 1, got " + ORDER);
    let _nbitLength = void 0;
    this.isLE = false;
    if (opts != null && typeof opts === "object") {
      if (typeof opts.BITS === "number")
        _nbitLength = opts.BITS;
      if (typeof opts.sqrt === "function")
        Object.defineProperty(this, "sqrt", { value: opts.sqrt, enumerable: true });
      if (typeof opts.isLE === "boolean")
        this.isLE = opts.isLE;
      if (opts.allowedLengths)
        this._lengths = Object.freeze(opts.allowedLengths.slice());
      if (typeof opts.modFromBytes === "boolean")
        this._mod = opts.modFromBytes;
    }
    const { nBitLength, nByteLength } = nLength(ORDER, _nbitLength);
    if (nByteLength > 2048)
      throw new Error("invalid field: expected ORDER of <= 2048 bytes");
    this.ORDER = ORDER;
    this.BITS = nBitLength;
    this.BYTES = nByteLength;
    Object.freeze(this);
  }
  create(num) {
    return mod(num, this.ORDER);
  }
  isValid(num) {
    if (typeof num !== "bigint")
      throw new TypeError("invalid field element: expected bigint, got " + typeof num);
    return _0n2 <= num && num < this.ORDER;
  }
  is0(num) {
    return num === _0n2;
  }
  // is valid and invertible
  isValidNot0(num) {
    return !this.is0(num) && this.isValid(num);
  }
  isOdd(num) {
    return (num & _1n2) === _1n2;
  }
  neg(num) {
    return mod(-num, this.ORDER);
  }
  eql(lhs, rhs) {
    return lhs === rhs;
  }
  sqr(num) {
    return mod(num * num, this.ORDER);
  }
  add(lhs, rhs) {
    return mod(lhs + rhs, this.ORDER);
  }
  sub(lhs, rhs) {
    return mod(lhs - rhs, this.ORDER);
  }
  mul(lhs, rhs) {
    return mod(lhs * rhs, this.ORDER);
  }
  pow(num, power) {
    return pow(num, power, this.ORDER);
  }
  div(lhs, rhs) {
    return mod(lhs * invert(rhs, this.ORDER), this.ORDER);
  }
  // Same as above, but doesn't normalize
  sqrN(num) {
    return num * num;
  }
  addN(lhs, rhs) {
    return lhs + rhs;
  }
  subN(lhs, rhs) {
    return lhs - rhs;
  }
  mulN(lhs, rhs) {
    return lhs * rhs;
  }
  inv(num) {
    return invert(num, this.ORDER);
  }
  sqrt(num) {
    let sqrt = FIELD_SQRT.get(this);
    if (!sqrt)
      FIELD_SQRT.set(this, sqrt = FpSqrt(this.ORDER));
    return sqrt(this, num);
  }
  toBytes(num) {
    return this.isLE ? numberToBytesLE(num, this.BYTES) : numberToBytesBE(num, this.BYTES);
  }
  fromBytes(bytes, skipValidation = false) {
    abytes2(bytes);
    const { _lengths: allowedLengths, BYTES, isLE, ORDER, _mod: modFromBytes } = this;
    if (allowedLengths) {
      if (bytes.length < 1 || !allowedLengths.includes(bytes.length) || bytes.length > BYTES) {
        throw new Error("Field.fromBytes: expected " + allowedLengths + " bytes, got " + bytes.length);
      }
      const padded = new Uint8Array(BYTES);
      padded.set(bytes, isLE ? 0 : padded.length - bytes.length);
      bytes = padded;
    }
    if (bytes.length !== BYTES)
      throw new Error("Field.fromBytes: expected " + BYTES + " bytes, got " + bytes.length);
    let scalar = isLE ? bytesToNumberLE(bytes) : bytesToNumberBE(bytes);
    if (modFromBytes)
      scalar = mod(scalar, ORDER);
    if (!skipValidation) {
      if (!this.isValid(scalar))
        throw new Error("invalid field element: outside of range 0..ORDER");
    }
    return scalar;
  }
  // TODO: we don't need it here, move out to separate fn
  invertBatch(lst) {
    return FpInvertBatch(this, lst, true);
  }
  // We can't move this out because Fp6, Fp12 implement it
  // and it's unclear what to return in there.
  cmov(a, b, condition) {
    abool(condition, "condition");
    return condition ? b : a;
  }
};
function Field(ORDER, opts = {}) {
  Object.freeze(_Field.prototype);
  return new _Field(ORDER, opts);
}
function getFieldBytesLength(fieldOrder) {
  if (typeof fieldOrder !== "bigint")
    throw new Error("field order must be bigint");
  if (fieldOrder <= _1n2)
    throw new Error("field order must be greater than 1");
  const bitLength = bitLen(fieldOrder - _1n2);
  return Math.ceil(bitLength / 8);
}
function getMinHashLength(fieldOrder) {
  const length = getFieldBytesLength(fieldOrder);
  return length + Math.ceil(length / 2);
}
function mapHashToField(key, fieldOrder, isLE = false) {
  abytes2(key);
  const len = key.length;
  const fieldLen = getFieldBytesLength(fieldOrder);
  const minLen = Math.max(getMinHashLength(fieldOrder), 16);
  if (len < minLen || len > 1024)
    throw new Error("expected " + minLen + "-1024 bytes of input, got " + len);
  const num = isLE ? bytesToNumberLE(key) : bytesToNumberBE(key);
  const reduced = mod(num, fieldOrder - _1n2) + _1n2;
  return isLE ? numberToBytesLE(reduced, fieldLen) : numberToBytesBE(reduced, fieldLen);
}

// node_modules/@noble/curves/abstract/curve.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var _0n3 = /* @__PURE__ */ BigInt(0);
var _1n3 = /* @__PURE__ */ BigInt(1);
var _4n2 = /* @__PURE__ */ BigInt(4);
var BLIND_BYTES = 16;
var BLIND_BITS = 128;
var FW_WINDOW = 5;
var TABLE_BYTES_MAX = /* @__PURE__ */ (() => 2 ** 31)();
function validatePointCons(Point) {
  const pc = Point;
  if (typeof pc !== "function")
    throw new TypeError('"Point" expected constructor, got type=' + typeof Point);
  afunction(pc.fromAffine, "Point.fromAffine");
  afunction(pc.fromBytes, "Point.fromBytes");
  afunction(pc.fromHex, "Point.fromHex");
  aobject2(pc.BASE, "Point.BASE");
  aobject2(pc.ZERO, "Point.ZERO");
  validateField(pc.Fp);
  validateField(pc.Fn);
}
function normalizeZ(c, points) {
  validatePointCons(c);
  validateMSMPoints(points, c);
  const invertedZs = FpInvertBatch(c.Fp, points.map((p) => p.Z));
  return points.map((p, i) => c.fromAffine(p.toAffine(invertedZs[i])));
}
function validateW(W, bits, min = 1) {
  if (!Number.isSafeInteger(W) || W < min || W > bits)
    throw new Error("invalid window size, expected [" + min + ".." + bits + "], got W=" + W);
}
function validateTableBytes(numPoints, fpBytes) {
  const bytes = numPoints * (4 * fpBytes + 128);
  if (bytes > TABLE_BYTES_MAX)
    throw new Error("invalid window size: table would need ~" + Math.ceil(bytes / 2 ** 20) + " MiB, max " + TABLE_BYTES_MAX / 2 ** 20 + " MiB");
}
function probeRandomBytes(randomBytes3, length) {
  if (randomBytes3 === void 0)
    return void 0;
  afunction(randomBytes3, "randomBytes");
  try {
    const probe = randomBytes3(length);
    if (!isBytes2(probe) || probe.length !== length)
      return void 0;
  } catch {
    return void 0;
  }
  return randomBytes3;
}
function validateMSMPoints(points, c) {
  aarray(points, "points");
  points.forEach((p, i) => {
    if (!(p instanceof c))
      throw new Error("invalid point at index " + i);
  });
}
function validateMSMScalars(scalars, field, maxScalar) {
  if (!Array.isArray(scalars))
    throw new Error("array of scalars expected");
  scalars.forEach((s, i) => {
    const ok = maxScalar === void 0 ? field.isValid(s) : isPosBig(s) && s < maxScalar;
    if (!ok)
      throw new Error("invalid scalar at index " + i);
  });
}
var pointWindowSizes = /* @__PURE__ */ new WeakMap();
function getWindowSize(P) {
  return pointWindowSizes.get(P) || 1;
}
function oddMultiples(p, size) {
  const dbl = p.double();
  const t = [p];
  for (let j = 1; j < size; j++)
    t.push(t[j - 1].add(dbl));
  return t;
}
function wnafDigits(n, W) {
  const size = 2 ** W;
  const half = size / 2;
  const mask = BigInt(size - 1);
  const d = [];
  while (n > _0n3) {
    let w = 0;
    if (n & _1n3) {
      w = Number(n & mask);
      if (w >= half)
        w -= size;
      n -= BigInt(w);
    }
    d.push(w);
    n >>= _1n3;
  }
  return d;
}
function signedWindowDigits(n, W, windows) {
  const size = 2 ** W;
  const half = size / 2;
  const mask = BigInt(size - 1);
  const shiftBy = BigInt(W);
  const d = [];
  for (let w = 0; w < windows; w++) {
    let v = Number(n & mask);
    n >>= shiftBy;
    if (v > half) {
      v -= size;
      n += _1n3;
    }
    d.push(v);
  }
  if (n !== _0n3)
    throw new Error("invalid wnaf");
  return d;
}
function wnafWalk(zero, tables, digits) {
  let max = 0;
  for (const d of digits)
    max = Math.max(max, d.length);
  let acc = zero;
  for (let bit = max - 1; bit >= 0; bit--) {
    if (bit !== max - 1)
      acc = acc.double();
    for (let i = 0; i < digits.length; i++) {
      const w = digits[i][bit];
      if (w) {
        const item = tables[i][Math.abs(w) - 1 >> 1];
        acc = acc.add(w < 0 ? item.negate() : item);
      }
    }
  }
  return acc;
}
var ScalarMultiplier = class {
  Point;
  BASE;
  ZERO;
  randomBytes;
  wnafPrecomputes = /* @__PURE__ */ new WeakMap();
  baseCanBeBlinded;
  bits;
  // Parametrized with a given Point class (not individual point)
  constructor(Point, randomBytes3) {
    validatePointCons(Point);
    this.randomBytes = probeRandomBytes(randomBytes3, BLIND_BYTES);
    this.Point = Point;
    this.BASE = Point.BASE;
    this.ZERO = Point.ZERO;
    this.bits = Point.Fn.BITS;
  }
  /**
   * Creates a signed fixed-window wNAF precomputation table: for every window w, the
   * multiples `[1..2^(W−1)]⋅2^(w⋅W)⋅P`, flattened. All doublings are baked into the table,
   * so cached multiplication is additions-only. `windows = ceil(bits/W) + 1`: the extra
   * window absorbs the final carry of signed-digit recoding.
   * For a 256-bit curve and W=6, the table is 44⋅32 = 1408 points.
   * @param point - Point instance
   * @param W - window size
   * @param bits - scalar bitlength the table must cover
   */
  buildWnafTable(point, W, bits) {
    const windows = Math.ceil(bits / W) + 1;
    const half = 2 ** (W - 1);
    const comp = [];
    let base = point;
    for (let w = 0; w < windows; w++) {
      let acc = base;
      for (let i = 0; i < half; i++) {
        comp.push(acc);
        acc = acc.add(base);
      }
      base = comp[comp.length - 1].double();
    }
    return { W, bits, windows, comp };
  }
  /**
   * Implements ec multiplication using precomputed signed fixed-window wNAF tables.
   * Constant-time: fixed window count with one table addition per window — zero digits feed
   * the fake accumulator — and no doublings; the lookup scans the whole window slice.
   * Scalar bounds are validated by the public entry points ({@link ScalarMultiplier.mulCT},
   * {@link ScalarMultiplier.mulCTBlinded}, {@link ScalarMultiplier.mulUnsafe});
   * signedWindowDigits throws if `n` exceeds the table.
   * @returns real and fake (for const-time) points
   */
  wnafCachedCT(precomputes, n) {
    const { W, windows, comp } = precomputes;
    const half = 2 ** (W - 1);
    const digits = signedWindowDigits(n, W, windows);
    let p = this.ZERO;
    let f = this.BASE;
    for (let w = 0; w < windows; w++) {
      const digit = digits[w];
      const start = w * half;
      const idx = Math.abs(digit) - 1;
      let sel = comp[start];
      for (let i = 1; i < half; i++)
        sel = i === idx ? comp[start + i] : sel;
      const neg = sel.negate();
      if (digit === 0)
        f = f.add(comp[start]);
      else
        p = p.add(digit < 0 ? neg : sel);
    }
    return { p, f };
  }
  // Cache key is point identity plus (W, bits); at most two entries exist per point (public-width
  // `Fn.BITS` and blinded `Fn.BITS + BLIND_BITS`). Callers must not reuse the same point with
  // incompatible `transform(...)` layouts and expect a separate cache entry.
  getWnafPrecomputes(W, point, bits, transform) {
    let entries = this.wnafPrecomputes.get(point);
    let comp = entries?.find((entry) => entry.W === W && entry.bits === bits);
    if (!comp) {
      comp = this.buildWnafTable(point, W, bits);
      if (typeof transform === "function")
        comp = { ...comp, comp: transform(comp.comp) };
      if (!entries) {
        entries = [];
        this.wnafPrecomputes.set(point, entries);
      }
      entries.push(comp);
    }
    return comp;
  }
  assertPoint(point) {
    if (!(point instanceof this.Point))
      throw new TypeError('"point" expected Point instance, got type=' + typeof point);
  }
  // Shared prologue of the constant-time entry points. Rejects scalar 0: in key/signature-style
  // callers a zero scalar means broken upstream plumbing, and concrete Points already reject it.
  // Uses inRange instead of Fn.isValidNot0: validateField() only certifies the arithmetic subset.
  validateMulInput(point, scalar) {
    this.assertPoint(point);
    if (!inRange(scalar, _1n3, this.Point.Fn.ORDER))
      throw new Error("invalid scalar");
  }
  // Constant-time dispatch shared by mulCT / mulCTBlinded. Un-precomputed points (W===1, e.g.
  // ECDH peer keys) skip building a throwaway cached table in favor of a small fixed-window
  // multiply. `n` must be < 2^bits.
  runCT(point, n, bits, transform) {
    const W = getWindowSize(point);
    if (W === 1)
      return this.fixedWindowCT(point, n, bits);
    return this.wnafCachedCT(this.getWnafPrecomputes(W, point, bits, transform), n);
  }
  mulCT(point, scalar, transform) {
    this.validateMulInput(point, scalar);
    return this.runCT(point, scalar, this.bits, transform);
  }
  mulCTBlinded(point, scalar, transform) {
    this.validateMulInput(point, scalar);
    if (this.randomBytes === void 0)
      throw new Error("randomBytes is required for scalar blinding");
    const bits = this.Point.Fn.BITS + BLIND_BITS;
    const blind = this.randomBytes(BLIND_BYTES);
    if (!isBytes2(blind) || blind.length !== BLIND_BYTES)
      throw new Error("randomBytes returned invalid byte array");
    blind[0] = blind[0] & 63 | 128;
    const n = scalar + bytesToNumberBE(blind) * this.Point.Fn.ORDER;
    return this.runCT(point, n, bits, transform);
  }
  /**
   * Constant-time multiplication `n*point` for an un-precomputed point, via a small fixed window.
   * A cached wNAF table only pays off when reused; a flat 2^FW_WINDOW table (`size-1` adds) is
   * far cheaper to build for a single use. The point-operation sequence is independent of `n`:
   * build the table, then per window exactly FW_WINDOW doublings, a data-oblivious scan over
   * every table entry, and one addition (adds the identity when the window digit is 0 — never
   * skipped).
   *
   * `n` must be `< 2^bits`. Assumes complete addition (adding the identity costs the same as any
   * add), which holds for the Weierstrass/Edwards point types used here. The table is left in
   * projective form (no normalizeZ): normalizing this small a table costs more than the
   * mixed-add savings it would buy for a single multiply.
   * @returns real point `p`; `f` duplicates it only to match {@link wnafCachedCT}'s return shape
   * (this path needs no fake accumulator — its op-count is already scalar-independent).
   */
  fixedWindowCT(point, n, bits) {
    const W = FW_WINDOW;
    const size = 1 << W;
    const mask = bitMask(W);
    const table = new Array(size);
    table[0] = this.ZERO;
    for (let i = 1; i < size; i++)
      table[i] = table[i - 1].add(point);
    const windows = Math.ceil(bits / W);
    let acc = this.ZERO;
    for (let window = windows - 1; window >= 0; window--) {
      if (window !== windows - 1)
        for (let d = 0; d < W; d++)
          acc = acc.double();
      const digit = Number(n >> BigInt(window * W) & mask);
      let sel = table[0];
      for (let i = 1; i < size; i++)
        sel = i === digit ? table[i] : sel;
      acc = acc.add(sel);
    }
    return { p: acc, f: acc };
  }
  shouldBlind(point, cofactor) {
    if (this.randomBytes === void 0)
      return false;
    if (cofactor === _1n3)
      return true;
    if (point !== this.BASE)
      return false;
    if (this.baseCanBeBlinded === void 0)
      this.baseCanBeBlinded = this.mulUnsafe(this.BASE, this.Point.Fn.ORDER).is0();
    return this.baseCanBeBlinded;
  }
  mulSecret(point, scalar, cofactor, transform) {
    return this.shouldBlind(point, cofactor) ? this.mulCTBlinded(point, scalar, transform) : this.mulCT(point, scalar, transform);
  }
  mulUnsafe(point, scalar, transform) {
    this.assertPoint(point);
    if (!isPosBig(scalar))
      throw new Error("invalid scalar");
    const W = getWindowSize(point);
    if (W === 1 || scalar >= this.Point.Fn.ORDER)
      return mulAddUnsafe(this.Point, [point], [scalar], true);
    const precomputes = this.getWnafPrecomputes(W, point, this.bits, transform);
    return this.wnafCachedCT(precomputes, scalar).p;
  }
  // Remembers the window size used for precomputed wNAF multiplication of the given point
  // and drops any previously built tables. Usually only the base point is precomputed.
  // W=1 resets the point to the un-precomputed (table-less) paths.
  // W is additionally capped so tables stay under ~2 GiB ({@link TABLE_BYTES_MAX}).
  setWindowSize(point, W) {
    this.assertPoint(point);
    validateW(W, this.bits);
    const windows = Math.ceil((this.bits + BLIND_BITS) / W) + 1;
    validateTableBytes(windows * 2 ** (W - 1), this.Point.Fp.BYTES);
    pointWindowSizes.set(point, W);
    this.wnafPrecomputes.delete(point);
  }
  // True when a window size is set: tables themselves are built lazily on first multiply.
  hasWindowSize(point) {
    return getWindowSize(point) !== 1;
  }
};
function mulAddUnsafe(c, points, scalars, allowOversized = false) {
  validatePointCons(c);
  validateMSMPoints(points, c);
  abool(allowOversized, "allowOversized");
  validateMSMScalars(scalars, c.Fn, allowOversized ? c.Fn.ORDER ** _4n2 : void 0);
  if (points.length !== scalars.length)
    throw new Error("arrays of points and scalars must have equal length");
  const tables = points.map((p) => oddMultiples(p, 4));
  const digits = scalars.map((n) => wnafDigits(n, 4));
  return wnafWalk(c.ZERO, tables, digits);
}
function createField(order, field, isLE) {
  if (field) {
    if (field.ORDER !== order)
      throw new Error("Field.ORDER must match order: Fp == p, Fn == n");
    validateField(field);
    return field;
  } else {
    return Field(order, { isLE });
  }
}
function createCurveFields(type, CURVE, curveOpts = {}, FpFnLE) {
  if (type !== "weierstrass" && type !== "edwards")
    throw new Error('expected curve type "weierstrass" or "edwards"');
  if (FpFnLE === void 0)
    FpFnLE = type === "edwards";
  if (!CURVE || typeof CURVE !== "object")
    throw new Error(`expected valid ${type} CURVE object`);
  validateObject(curveOpts);
  for (const p of ["p", "n", "h"]) {
    const val = CURVE[p];
    if (!(isPosBig(val) && val !== _0n3))
      throw new Error(`CURVE.${p} must be positive bigint`);
  }
  const Fp2 = createField(CURVE.p, curveOpts.Fp, FpFnLE);
  const Fn = createField(CURVE.n, curveOpts.Fn, FpFnLE);
  const _b = type === "weierstrass" ? "b" : "d";
  const params = ["Gx", "Gy", "a", _b];
  for (const p of params) {
    if (!Fp2.isValid(CURVE[p]))
      throw new Error(`CURVE.${p} must be valid field element of CURVE.Fp`);
  }
  CURVE = Object.freeze(Object.assign({}, CURVE));
  return { CURVE, Fp: Fp2, Fn };
}
function createKeygen(randomSecretKey, getPublicKey) {
  return function keygen(seed) {
    const secretKey = randomSecretKey(seed);
    return { secretKey, publicKey: getPublicKey(secretKey) };
  };
}

// node_modules/@noble/curves/abstract/edwards.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var _0n4 = /* @__PURE__ */ BigInt(0);
var _1n4 = /* @__PURE__ */ BigInt(1);
var _2n2 = /* @__PURE__ */ BigInt(2);
var _4n3 = /* @__PURE__ */ BigInt(4);
var _8n2 = /* @__PURE__ */ BigInt(8);
function isEdValidXY(Fp2, CURVE, x, y) {
  const x2 = Fp2.sqr(x);
  const y2 = Fp2.sqr(y);
  const left = Fp2.add(Fp2.mul(CURVE.a, x2), y2);
  const right = Fp2.add(Fp2.ONE, Fp2.mul(CURVE.d, Fp2.mul(x2, y2)));
  return Fp2.eql(left, right);
}
function edwards(params, extraOpts = {}) {
  validateObject(extraOpts, {}, {}, "extraOpts");
  const opts = extraOpts;
  const validated = createCurveFields("edwards", params, opts, opts.FpFnLE);
  const { Fp: Fp2, Fn } = validated;
  let CURVE = validated.CURVE;
  const { h: cofactor } = CURVE;
  if (FpLegendre(Fp2, CURVE.a) !== 1)
    throw new Error("edwards: CURVE.a must be a square in Fp for complete addition formulas");
  if (FpLegendre(Fp2, CURVE.d) !== -1)
    throw new Error("edwards: CURVE.d must be a non-square in Fp for complete addition formulas");
  validateObject(opts, {}, { uvRatio: "function", randomBytes: "function" });
  const randomBytes3 = opts.randomBytes === void 0 ? randomBytes2 : opts.randomBytes;
  const MASK = _2n2 << BigInt(Fp2.BYTES * 8) - _1n4;
  function isOdd(n) {
    if (!Fp2.isOdd)
      throw new Error("Field does not have .isOdd()");
    return Fp2.isOdd(n);
  }
  const uvRatio2 = opts.uvRatio === void 0 ? (u, v) => {
    try {
      return { isValid: true, value: Fp2.sqrt(Fp2.div(u, v)) };
    } catch (e) {
      return { isValid: false, value: _0n4 };
    }
  } : opts.uvRatio;
  if (!isEdValidXY(Fp2, CURVE, CURVE.Gx, CURVE.Gy))
    throw new Error("bad curve params: generator point");
  const mulA = Fp2.eql(CURVE.a, Fp2.neg(Fp2.ONE)) ? (x) => Fp2.neg(x) : Fp2.eql(CURVE.a, Fp2.ONE) ? (x) => x : (x) => Fp2.mul(CURVE.a, x);
  function acoord(title, n, banZero = false) {
    const min = banZero ? _1n4 : _0n4;
    aInRange("coordinate " + title, n, min, MASK);
    return n;
  }
  function aedpoint(other) {
    if (!(other instanceof Point))
      throw new Error("EdwardsPoint expected");
  }
  class Point {
    static BASE = new Point(CURVE.Gx, CURVE.Gy, Fp2.ONE, Fp2.mul(CURVE.Gx, CURVE.Gy));
    static ZERO = new Point(Fp2.ZERO, Fp2.ONE, Fp2.ONE, Fp2.ZERO);
    static Fp = Fp2;
    static Fn = Fn;
    X;
    Y;
    Z;
    T;
    constructor(X, Y, Z, T) {
      this.X = acoord("x", X);
      this.Y = acoord("y", Y);
      this.Z = acoord("z", Z, true);
      this.T = acoord("t", T);
      Object.freeze(this);
    }
    static CURVE() {
      return CURVE;
    }
    /**
     * Create one extended Edwards point from affine coordinates.
     * Does NOT validate that the point is on-curve or torsion-free.
     * Use `.assertValidity()` on adversarial inputs.
     */
    static fromAffine(p) {
      if (p instanceof Point)
        throw new Error("extended point not allowed");
      const { x, y } = p || {};
      acoord("x", x);
      acoord("y", y);
      return new Point(x, y, Fp2.ONE, Fp2.mul(x, y));
    }
    // Uses algo from RFC8032 5.1.3.
    static fromBytes(bytes, zip215 = false) {
      const len = Fp2.BYTES;
      const { a, d } = CURVE;
      bytes = copyBytes(abytes2(bytes, len, "point"));
      abool(zip215, "zip215");
      const normed = copyBytes(bytes);
      const lastByte = bytes[len - 1];
      normed[len - 1] = lastByte & ~128;
      const y = bytesToNumberLE(normed);
      const max = zip215 ? MASK : Fp2.ORDER;
      aInRange("point.y", y, _0n4, max);
      const y2 = Fp2.sqr(y);
      const u = Fp2.sub(y2, Fp2.ONE);
      const v = Fp2.sub(Fp2.mulN(d, y2), a);
      let { isValid, value: x } = uvRatio2(u, v);
      if (!isValid)
        throw new Error("bad point: invalid y coordinate");
      const isXOdd = isOdd(x);
      const isLastByteOdd = (lastByte & 128) !== 0;
      if (!zip215 && Fp2.is0(x) && isLastByteOdd)
        throw new Error("bad point: x=0 and x_0=1");
      if (isLastByteOdd !== isXOdd)
        x = Fp2.neg(x);
      return Point.fromAffine({ x, y });
    }
    static fromHex(hex, zip215 = false) {
      return Point.fromBytes(hexToBytes2(hex), zip215);
    }
    get x() {
      return this.toAffine().x;
    }
    get y() {
      return this.toAffine().y;
    }
    precompute(windowSize = 6, isLazy = true) {
      wnaf.setWindowSize(this, windowSize);
      if (!isLazy)
        this.multiply(_2n2);
      return this;
    }
    // Useful in fromAffine() - not for fromBytes(), which always created valid points.
    assertValidity() {
      const p = this;
      const { a, d } = CURVE;
      if (p.is0())
        throw new Error("bad point: ZERO");
      const { X, Y, Z, T } = p;
      const X2 = Fp2.sqr(X);
      const Y2 = Fp2.sqr(Y);
      const Z2 = Fp2.sqr(Z);
      const Z4 = Fp2.sqr(Z2);
      const aX2 = Fp2.mul(X2, a);
      const left = Fp2.mul(Fp2.add(aX2, Y2), Z2);
      const right = Fp2.add(Z4, Fp2.mul(d, Fp2.mul(X2, Y2)));
      if (!Fp2.eql(left, right))
        throw new Error("bad point: equation left != right (1)");
      const XY = Fp2.mul(X, Y);
      const ZT = Fp2.mul(Z, T);
      if (!Fp2.eql(XY, ZT))
        throw new Error("bad point: equation left != right (2)");
    }
    // Compare one point to another.
    equals(other) {
      aedpoint(other);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      const { X: X2, Y: Y2, Z: Z2 } = other;
      const X1Z2 = Fp2.mul(X1, Z2);
      const X2Z1 = Fp2.mul(X2, Z1);
      const Y1Z2 = Fp2.mul(Y1, Z2);
      const Y2Z1 = Fp2.mul(Y2, Z1);
      return Fp2.eql(X1Z2, X2Z1) && Fp2.eql(Y1Z2, Y2Z1);
    }
    is0() {
      return this.equals(Point.ZERO);
    }
    negate() {
      return new Point(Fp2.neg(this.X), this.Y, this.Z, Fp2.neg(this.T));
    }
    // Fast algo for doubling Extended Point.
    // https://hyperelliptic.org/EFD/g1p/auto-twisted-extended.html#doubling-dbl-2008-hwcd
    // Cost: 4M + 4S + 1*a + 6add + 1*2.
    double() {
      const { X: X1, Y: Y1, Z: Z1 } = this;
      const A = Fp2.sqr(X1);
      const B = Fp2.sqr(Y1);
      const C = Fp2.mul(Fp2.sqr(Z1), _2n2);
      const D = mulA(A);
      const x1y1 = Fp2.addN(X1, Y1);
      const E = Fp2.sub(Fp2.subN(Fp2.sqr(x1y1), A), B);
      const G = Fp2.addN(D, B);
      const F = Fp2.subN(G, C);
      const H = Fp2.subN(D, B);
      const X3 = Fp2.mul(E, F);
      const Y3 = Fp2.mul(G, H);
      const T3 = Fp2.mul(E, H);
      const Z3 = Fp2.mul(F, G);
      return new Point(X3, Y3, Z3, T3);
    }
    // Fast algo for adding 2 Extended Points.
    // https://hyperelliptic.org/EFD/g1p/auto-twisted-extended.html#addition-add-2008-hwcd
    // Cost: 9M + 1*a + 1*d + 7add.
    add(other) {
      aedpoint(other);
      const { d } = CURVE;
      const { X: X1, Y: Y1, Z: Z1, T: T1 } = this;
      const { X: X2, Y: Y2, Z: Z2, T: T2 } = other;
      const A = Fp2.mul(X1, X2);
      const B = Fp2.mul(Y1, Y2);
      const C = Fp2.mul(Fp2.mulN(T1, d), T2);
      const D = Fp2.mul(Z1, Z2);
      const E = Fp2.sub(Fp2.subN(Fp2.mulN(Fp2.addN(X1, Y1), Fp2.addN(X2, Y2)), A), B);
      const F = Fp2.subN(D, C);
      const G = Fp2.addN(D, C);
      const H = Fp2.sub(B, mulA(A));
      const X3 = Fp2.mul(E, F);
      const Y3 = Fp2.mul(G, H);
      const T3 = Fp2.mul(E, H);
      const Z3 = Fp2.mul(F, G);
      return new Point(X3, Y3, Z3, T3);
    }
    subtract(other) {
      aedpoint(other);
      return this.add(other.negate());
    }
    // Constant-time multiplication.
    multiply(scalar) {
      if (!Fn.isValidNot0(scalar))
        throw new RangeError("invalid scalar: expected 1 <= sc < curve.n");
      const { p, f } = wnaf.mulSecret(this, scalar, cofactor, normalize);
      return normalize([p, f])[0];
    }
    // Non-constant-time multiplication. Uses double-and-add algorithm.
    // It's faster, but should only be used when you don't care about
    // an exposed private key e.g. sig verification.
    // Keeps the same subgroup-scalar contract: 0 is allowed for public-scalar callers, but
    // n and larger values are rejected instead of being reduced mod n to the identity point.
    multiplyUnsafe(scalar) {
      if (!Fn.isValid(scalar))
        throw new RangeError("invalid scalar: expected 0 <= sc < curve.n");
      if (scalar === _0n4)
        return Point.ZERO;
      if (this.is0() || scalar === _1n4)
        return this;
      return wnaf.mulUnsafe(this, scalar, normalize);
    }
    // Checks if point is of small order.
    // If you add something to small order point, you will have "dirty"
    // point with torsion component.
    // Clears cofactor and checks if the result is 0.
    isSmallOrder() {
      return this.clearCofactor().is0();
    }
    // Multiplies point by curve order and checks if the result is 0.
    // Returns `false` is the point is dirty.
    isTorsionFree() {
      return wnaf.mulUnsafe(this, CURVE.n).is0();
    }
    // Converts Extended point to default (x, y) coordinates.
    // Can accept precomputed Z^-1 - for example, from invertBatch.
    toAffine(invertedZ) {
      const p = this;
      let iz = invertedZ;
      if (iz != null && typeof iz !== "bigint")
        throw new TypeError('"invertedZ" expected bigint, got type=' + typeof iz);
      const { X, Y, Z } = p;
      const is0 = p.is0();
      if (iz == null)
        iz = is0 ? Fp2.create(_8n2) : Fp2.inv(Z);
      const x = Fp2.mul(X, iz);
      const y = Fp2.mul(Y, iz);
      const zz = Fp2.mul(Z, iz);
      if (is0)
        return { x: Fp2.ZERO, y: Fp2.ONE };
      if (!Fp2.eql(zz, Fp2.ONE))
        throw new Error("invZ was invalid");
      return { x, y };
    }
    clearCofactor() {
      if (cofactor === _1n4)
        return this;
      if (cofactor === _2n2)
        return this.double();
      if (cofactor === _4n3)
        return this.double().double();
      if (cofactor === _8n2)
        return this.double().double().double();
      return this.multiplyUnsafe(cofactor);
    }
    toBytes() {
      const { x, y } = this.toAffine();
      const bytes = Fp2.toBytes(y);
      bytes[bytes.length - 1] |= isOdd(x) ? 128 : 0;
      return bytes;
    }
    toHex() {
      return bytesToHex2(this.toBytes());
    }
    toString() {
      return `<Point ${this.is0() ? "ZERO" : this.toHex()}>`;
    }
  }
  const normalize = (points) => normalizeZ(Point, points);
  const wnaf = new ScalarMultiplier(Point, randomBytes3);
  if (wnaf.bits >= 6)
    Point.BASE.precompute(6);
  Object.freeze(Point.prototype);
  Object.freeze(Point);
  return Point;
}
function eddsa(Point, cHash, eddsaOpts = {}) {
  validatePointCons(Point);
  if (typeof cHash !== "function")
    throw new Error('"hash" function param is required');
  const hash = cHash;
  const opts = eddsaOpts;
  validateObject(opts, {}, {
    adjustScalarBytes: "function",
    randomBytes: "function",
    domain: "function",
    prehash: "function",
    zip215: "boolean",
    mapToCurve: "function",
    toMontgomery: "function",
    toMontgomerySecret: "function"
  });
  const { prehash } = opts;
  const { BASE: BASE2, Fp: Fp2, Fn } = Point;
  const outputLen = hash.outputLen;
  const expectedLen = 2 * Fp2.BYTES;
  if (outputLen !== void 0) {
    asafenumber(outputLen, "hash.outputLen");
    if (outputLen !== expectedLen)
      throw new Error(`hash.outputLen must be ${expectedLen}, got ${outputLen}`);
  }
  const randomBytes3 = opts.randomBytes === void 0 ? randomBytes2 : opts.randomBytes;
  const toMontgomery2 = opts.toMontgomery;
  const toMontgomerySecret2 = opts.toMontgomerySecret;
  const adjustScalarBytes2 = opts.adjustScalarBytes === void 0 ? (bytes) => bytes : opts.adjustScalarBytes;
  const domain = opts.domain === void 0 ? (data, ctx, phflag) => {
    abool(phflag, "phflag");
    if (ctx.length || phflag)
      throw new Error("Contexts/pre-hash are not supported");
    return data;
  } : opts.domain;
  function modN_LE(hash2) {
    return Fn.create(bytesToNumberLE(hash2));
  }
  function getPrivateScalar(key) {
    const len = lengths.secretKey;
    abytes2(key, lengths.secretKey, "secretKey");
    const hashed = abytes2(hash(key), 2 * len, "hashedSecretKey");
    const head = adjustScalarBytes2(hashed.slice(0, len));
    const prefix = hashed.slice(len, 2 * len);
    const scalar = modN_LE(head);
    return { head, prefix, scalar };
  }
  function getExtendedPublicKey(secretKey) {
    const { head, prefix, scalar } = getPrivateScalar(secretKey);
    const point = BASE2.multiply(scalar);
    const pointBytes = point.toBytes();
    return { head, prefix, scalar, point, pointBytes };
  }
  function getPublicKey(secretKey) {
    return getExtendedPublicKey(secretKey).pointBytes;
  }
  function hashDomainToScalar(context = Uint8Array.of(), ...msgs) {
    const msg = concatBytes2(...msgs);
    return modN_LE(hash(domain(msg, abytes2(context, void 0, "context"), !!prehash)));
  }
  function sign(msg, secretKey, options = {}) {
    validateObject(options, {}, {}, "options");
    msg = copyBytes(abytes2(msg, void 0, "message"));
    if (prehash)
      msg = prehash(msg);
    const { prefix, scalar, pointBytes } = getExtendedPublicKey(secretKey);
    const r = hashDomainToScalar(options.context, prefix, msg);
    const R = BASE2.multiply(r).toBytes();
    const k = hashDomainToScalar(options.context, R, pointBytes, msg);
    const s = Fn.create(r + k * scalar);
    if (!Fn.isValid(s))
      throw new Error("sign failed: invalid s");
    const rs = concatBytes2(R, Fn.toBytes(s));
    return abytes2(rs, lengths.signature, "result");
  }
  const verifyOpts = {
    zip215: opts.zip215
  };
  function verify(sig, msg, publicKey, options = verifyOpts) {
    validateObject(options);
    const { context } = options;
    const zip215 = options.zip215 === void 0 ? !!verifyOpts.zip215 : options.zip215;
    const len = lengths.signature;
    sig = abytes2(sig, len, "signature");
    msg = abytes2(msg, void 0, "message");
    publicKey = abytes2(publicKey, lengths.publicKey, "publicKey");
    if (zip215 !== void 0)
      abool(zip215, "zip215");
    if (prehash)
      msg = prehash(msg);
    const mid = len / 2;
    const r = sig.subarray(0, mid);
    const s = bytesToNumberLE(sig.subarray(mid, len));
    let A, R, SB;
    try {
      A = Point.fromBytes(publicKey, zip215);
      R = Point.fromBytes(r, zip215);
      SB = BASE2.multiplyUnsafe(s);
    } catch (error) {
      return false;
    }
    if (!zip215 && A.isSmallOrder())
      return false;
    const k = hashDomainToScalar(context, r, publicKey, msg);
    const RkA = R.add(A.multiplyUnsafe(k));
    return RkA.subtract(SB).clearCofactor().is0();
  }
  const _size = Fp2.BYTES;
  const lengths = {
    secretKey: _size,
    publicKey: _size,
    signature: 2 * _size,
    seed: _size
  };
  function randomSecretKey(seed) {
    seed = seed === void 0 ? randomBytes3(lengths.seed) : seed;
    return abytes2(seed, lengths.seed, "seed");
  }
  function isValidSecretKey(key) {
    return isBytes2(key) && key.length === lengths.secretKey;
  }
  function isValidPublicKey(key, zip215) {
    try {
      return !!Point.fromBytes(key, zip215 === void 0 ? verifyOpts.zip215 : zip215);
    } catch (error) {
      return false;
    }
  }
  const utils = {
    getExtendedPublicKey,
    randomSecretKey,
    isValidSecretKey,
    isValidPublicKey,
    /** Converts an Edwards public key to a companion Montgomery public key. */
    toMontgomery(publicKey) {
      if (toMontgomery2 === void 0)
        throw new Error("Montgomery conversion is not supported for this curve");
      return toMontgomery2(Point.fromBytes(publicKey));
    },
    toMontgomerySecret(secretKey) {
      if (toMontgomerySecret2 === void 0)
        throw new Error("Montgomery conversion is not supported for this curve");
      return toMontgomerySecret2(secretKey);
    }
  };
  Object.freeze(lengths);
  Object.freeze(utils);
  return Object.freeze({
    keygen: createKeygen(randomSecretKey, getPublicKey),
    getPublicKey,
    sign,
    verify,
    utils,
    Point,
    lengths
  });
}

// node_modules/@noble/curves/ed25519.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var _1n5 = /* @__PURE__ */ BigInt(1);
var _2n3 = /* @__PURE__ */ BigInt(2);
var _5n2 = /* @__PURE__ */ BigInt(5);
var _8n3 = /* @__PURE__ */ BigInt(8);
var ed25519_CURVE_p = /* @__PURE__ */ BigInt("0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffed");
var ed25519_CURVE = /* @__PURE__ */ (() => ({
  p: ed25519_CURVE_p,
  n: BigInt("0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed"),
  h: _8n3,
  a: BigInt("0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffec"),
  d: BigInt("0x52036cee2b6ffe738cc740797779e89800700a4d4141d8ab75eb4dca135978a3"),
  Gx: BigInt("0x216936d3cd6e53fec0a4e231fdd6dc5c692cc7609525a7b2c9562d608f25d51a"),
  Gy: BigInt("0x6666666666666666666666666666666666666666666666666666666666666658")
}))();
function ed25519_pow_2_252_3(x) {
  const _10n = BigInt(10), _20n = BigInt(20), _40n = BigInt(40), _80n = BigInt(80);
  const P = ed25519_CURVE_p;
  const x2 = x * x % P;
  const b2 = x2 * x % P;
  const b4 = pow2(b2, _2n3, P) * b2 % P;
  const b5 = pow2(b4, _1n5, P) * x % P;
  const b10 = pow2(b5, _5n2, P) * b5 % P;
  const b20 = pow2(b10, _10n, P) * b10 % P;
  const b40 = pow2(b20, _20n, P) * b20 % P;
  const b80 = pow2(b40, _40n, P) * b40 % P;
  const b160 = pow2(b80, _80n, P) * b80 % P;
  const b240 = pow2(b160, _80n, P) * b80 % P;
  const b250 = pow2(b240, _10n, P) * b10 % P;
  const pow_p_5_8 = pow2(b250, _2n3, P) * x % P;
  return { pow_p_5_8, b2 };
}
function adjustScalarBytes(bytes) {
  bytes[0] &= 248;
  bytes[31] &= 127;
  bytes[31] |= 64;
  return bytes;
}
var ED25519_SQRT_M1 = /* @__PURE__ */ BigInt("19681161376707505956807079304988542015446066515923890162744021073123829784752");
function uvRatio(u, v) {
  const P = ed25519_CURVE_p;
  const v3 = mod(v * v * v, P);
  const v7 = mod(v3 * v3 * v, P);
  const pow3 = ed25519_pow_2_252_3(u * v7).pow_p_5_8;
  let x = mod(u * v3 * pow3, P);
  const vx2 = mod(v * x * x, P);
  const root1 = x;
  const root2 = mod(x * ED25519_SQRT_M1, P);
  const useRoot1 = vx2 === u;
  const useRoot2 = vx2 === mod(-u, P);
  const noRoot = vx2 === mod(-u * ED25519_SQRT_M1, P);
  if (useRoot1)
    x = root1;
  if (useRoot2 || noRoot)
    x = root2;
  if (isNegativeLE(x, P))
    x = mod(-x, P);
  return { isValid: useRoot1 || useRoot2, value: x };
}
var ed25519_Point = /* @__PURE__ */ edwards(ed25519_CURVE, { uvRatio });
var Fp = /* @__PURE__ */ (() => ed25519_Point.Fp)();
function toMontgomery(point) {
  const { y } = point;
  return Fp.toBytes(Fp.div(_1n5 + y, _1n5 - y));
}
function toMontgomerySecret(secretKey) {
  const size = ed25519_Point.Fp.BYTES;
  abytes(secretKey, size);
  return adjustScalarBytes(sha512(secretKey.subarray(0, size))).subarray(0, size);
}
function ed(opts) {
  return eddsa(ed25519_Point, sha512, Object.assign({ adjustScalarBytes, toMontgomery, toMontgomerySecret, zip215: true }, opts));
}
var ed25519 = /* @__PURE__ */ ed({});

// src/json.ts
var JsonNumber = class {
  raw;
  value;
  constructor(raw) {
    this.raw = raw;
    this.value = Number(raw);
  }
  /** True if the token is a plain nonnegative decimal integer without leading zeros. */
  isCanonicalNonnegativeInteger() {
    return /^(0|[1-9][0-9]*)$/.test(this.raw);
  }
};
var REQ = "\xA77";
function parseJsonBytes(bytes, options = {}) {
  const path = options.path;
  if (bytes.length >= 3 && bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) {
    fail("json.bom", REQ, "JSON must not begin with a UTF-8 byte-order mark", { path });
  }
  const text = utf8DecodeStrict(bytes, REQ, path);
  return parseJsonText(text, options);
}
function parseJsonText(text, options = {}) {
  const parser = new Parser(text, options.maxDepth ?? 128, options.path);
  return parser.parseDocument();
}
var Parser = class {
  #s;
  #i = 0;
  #maxDepth;
  #path;
  constructor(s, maxDepth, path) {
    this.#s = s;
    this.#maxDepth = maxDepth;
    this.#path = path;
  }
  #fail(code, message) {
    return fail(code, REQ, `${message} at character ${this.#i}`, { path: this.#path });
  }
  parseDocument() {
    this.#ws();
    const value = this.#value(0);
    this.#ws();
    if (this.#i !== this.#s.length) this.#fail("json.trailing_data", "Unexpected data after JSON value");
    return value;
  }
  #ws() {
    const s = this.#s;
    while (this.#i < s.length) {
      const c = s.charCodeAt(this.#i);
      if (c === 32 || c === 9 || c === 10 || c === 13) this.#i++;
      else break;
    }
  }
  #value(depth) {
    const s = this.#s;
    if (this.#i >= s.length) this.#fail("json.unexpected_end", "Unexpected end of JSON");
    const c = s[this.#i];
    switch (c) {
      case "{":
        return this.#object(depth + 1);
      case "[":
        return this.#array(depth + 1);
      case '"':
        return this.#string();
      case "t":
        return this.#literal("true", true);
      case "f":
        return this.#literal("false", false);
      case "n":
        return this.#literal("null", null);
      default:
        if (c === "-" || c !== void 0 && c >= "0" && c <= "9") return this.#number();
        return this.#fail("json.syntax", "Unexpected character");
    }
  }
  #literal(word, value) {
    if (this.#s.startsWith(word, this.#i)) {
      this.#i += word.length;
      return value;
    }
    return this.#fail("json.syntax", "Invalid literal");
  }
  #enter(depth) {
    if (depth > this.#maxDepth) {
      incomplete("budget.json_depth", "\xA76", `JSON nesting exceeds local limit of ${this.#maxDepth}`, {
        path: this.#path
      });
    }
  }
  #object(depth) {
    this.#enter(depth);
    const s = this.#s;
    this.#i++;
    const out = /* @__PURE__ */ new Map();
    this.#ws();
    if (s[this.#i] === "}") {
      this.#i++;
      return out;
    }
    for (; ; ) {
      this.#ws();
      if (s[this.#i] !== '"') this.#fail("json.syntax", "Expected object key");
      const key = this.#string();
      if (out.has(key)) {
        fail("json.duplicate_key", REQ, "Duplicate object key after escape decoding", {
          path: this.#path,
          observed: key
        });
      }
      this.#ws();
      if (s[this.#i] !== ":") this.#fail("json.syntax", 'Expected ":"');
      this.#i++;
      this.#ws();
      out.set(key, this.#value(depth));
      this.#ws();
      const c = s[this.#i];
      if (c === ",") {
        this.#i++;
        continue;
      }
      if (c === "}") {
        this.#i++;
        return out;
      }
      this.#fail("json.syntax", 'Expected "," or "}"');
    }
  }
  #array(depth) {
    this.#enter(depth);
    const s = this.#s;
    this.#i++;
    const out = [];
    this.#ws();
    if (s[this.#i] === "]") {
      this.#i++;
      return out;
    }
    for (; ; ) {
      this.#ws();
      out.push(this.#value(depth));
      this.#ws();
      const c = s[this.#i];
      if (c === ",") {
        this.#i++;
        continue;
      }
      if (c === "]") {
        this.#i++;
        return out;
      }
      this.#fail("json.syntax", 'Expected "," or "]"');
    }
  }
  #hex4() {
    const h = this.#s.slice(this.#i, this.#i + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(h)) this.#fail("json.bad_escape", "Invalid \\u escape");
    this.#i += 4;
    return Number.parseInt(h, 16);
  }
  #string() {
    const s = this.#s;
    this.#i++;
    let out = "";
    let runStart = this.#i;
    for (; ; ) {
      if (this.#i >= s.length) this.#fail("json.unterminated_string", "Unterminated string");
      const c = s.charCodeAt(this.#i);
      if (c === 34) {
        out += s.slice(runStart, this.#i);
        this.#i++;
        return out;
      }
      if (c < 32) this.#fail("json.control_character", "Unescaped control character in string");
      if (c !== 92) {
        this.#i++;
        continue;
      }
      out += s.slice(runStart, this.#i);
      this.#i++;
      const e = s[this.#i];
      this.#i++;
      switch (e) {
        case '"':
          out += '"';
          break;
        case "\\":
          out += "\\";
          break;
        case "/":
          out += "/";
          break;
        case "b":
          out += "\b";
          break;
        case "f":
          out += "\f";
          break;
        case "n":
          out += "\n";
          break;
        case "r":
          out += "\r";
          break;
        case "t":
          out += "	";
          break;
        case "u": {
          const u = this.#hex4();
          if (u >= 56320 && u <= 57343) {
            fail("json.unpaired_surrogate", REQ, "Unpaired low surrogate escape", { path: this.#path });
          }
          if (u >= 55296 && u <= 56319) {
            if (s[this.#i] !== "\\" || s[this.#i + 1] !== "u") {
              fail("json.unpaired_surrogate", REQ, "Unpaired high surrogate escape", { path: this.#path });
            }
            this.#i += 2;
            const low = this.#hex4();
            if (low < 56320 || low > 57343) {
              fail("json.unpaired_surrogate", REQ, "High surrogate escape not followed by a low surrogate", {
                path: this.#path
              });
            }
            out += String.fromCharCode(u, low);
          } else {
            out += String.fromCharCode(u);
          }
          break;
        }
        default:
          this.#i--;
          this.#fail("json.bad_escape", "Invalid escape sequence");
      }
      runStart = this.#i;
    }
  }
  #number() {
    const s = this.#s;
    const start = this.#i;
    const re = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
    re.lastIndex = start;
    const m = re.exec(s);
    if (!m || m[0].length === 0 || m[0] === "-") this.#fail("json.bad_number", "Invalid number");
    this.#i = start + m[0].length;
    const next = s[this.#i];
    if (next !== void 0 && /[0-9.eE+-]/.test(next)) this.#fail("json.bad_number", "Invalid number");
    return new JsonNumber(m[0]);
  }
};
function isObject(v) {
  return v instanceof Map;
}
function isArray(v) {
  return Array.isArray(v);
}
function toPlain(v) {
  if (v instanceof JsonNumber) return v.value;
  if (Array.isArray(v)) return v.map(toPlain);
  if (v instanceof Map) {
    const out = /* @__PURE__ */ Object.create(null);
    for (const [k, x] of v) out[k] = toPlain(x);
    return out;
  }
  return v;
}

// src/ed25519.ts
var L = 2n ** 252n + 27742317777372353535851937790883648493n;
function parsePublicJwk(value, path = "public_key") {
  if (!isObject(value)) fail("key.type", "\xA75.1", "Public key must be a JSON object", { path });
  for (const k of value.keys()) {
    check(k === "kty" || k === "crv" || k === "x", "key.extra_field", "\xA75.1", "Only kty, crv, and x are permitted", {
      path: `${path}/${k}`
    });
  }
  const kty = value.get("kty");
  const crv = value.get("crv");
  const x = value.get("x");
  check(kty === "OKP", "key.kty", "\xA75.1", 'kty must be "OKP"', { path: `${path}/kty`, observed: kty });
  check(crv === "Ed25519", "key.crv", "\xA75.1", 'crv must be "Ed25519"', { path: `${path}/crv`, observed: crv });
  if (typeof x !== "string") fail("key.x", "\xA75.1", "x must be a string", { path: `${path}/x` });
  const bytes = decodePublicKeyX(x, `${path}/x`);
  return { jwk: { kty: "OKP", crv: "Ed25519", x }, bytes };
}
function decodePublicKeyX(x, path = "x") {
  const bytes = /^[A-Za-z0-9_-]{43}$/.test(x) ? base64UrlDecodeStrict(x) : null;
  if (bytes?.length !== 32 || base64UrlEncode(bytes) !== x) {
    fail("key.x_encoding", "\xA75.1", "x must be canonical unpadded base64url of 32 bytes", { path, observed: x });
  }
  checkSubgroupPoint(bytes, "key.point", path);
  return bytes;
}
function isCanonicalPublicKeyX(x) {
  try {
    decodePublicKeyX(x);
    return true;
  } catch {
    return false;
  }
}
function checkSubgroupPoint(encoded, code, path) {
  let point;
  try {
    point = ed25519.Point.fromBytes(encoded, false);
  } catch {
    fail(code, "\xA75.1", "Point is not a canonical Ed25519 encoding", { path });
  }
  check(!point.is0(), code, "\xA75.1", "Point must not be the identity", { path });
  check(point.isTorsionFree(), code, "\xA75.1", "Point must be in the prime-order subgroup", { path });
}
function verifyEd25519(publicKey, message, signature, path = "signature") {
  check(signature.length === 64, "signature.length", "\xA73, \xA75.1", "Signature must be exactly 64 raw bytes", {
    path,
    observed: signature.length
  });
  check(publicKey.length === 32, "key.length", "\xA75.1", "Public key must be 32 bytes", { path });
  checkSubgroupPoint(publicKey, "key.point", path);
  checkSubgroupPoint(signature.subarray(0, 32), "signature.r_point", path);
  let s = 0n;
  for (let i = 63; i >= 32; i--) s = s << 8n | BigInt(signature[i] ?? 0);
  check(s < L, "signature.s_range", "\xA75.1", "Signature scalar S must be less than L", { path });
  let ok = false;
  try {
    ok = ed25519.verify(signature, message, publicKey, { zip215: false });
  } catch {
    ok = false;
  }
  check(ok, "signature.invalid", "\xA75.1", "Ed25519 signature verification failed", { path });
}
function signEd25519(seed, message) {
  return ed25519.sign(message, seed);
}
function publicJwkFromSeed(seed) {
  return { kty: "OKP", crv: "Ed25519", x: base64UrlEncode(ed25519.getPublicKey(seed)) };
}

// src/ids.ts
var DIGEST = /^[0-9a-f]{64}$/;
function isDigest(value) {
  return typeof value === "string" && DIGEST.test(value);
}
function isPublicationId(value) {
  return typeof value === "string" && value.startsWith("sha256:") && DIGEST.test(value.slice(7));
}
function parsePublicationRef(value, accept = ["digest", "id", "sci"]) {
  if (accept.includes("digest") && DIGEST.test(value)) return value;
  if (accept.includes("id") && value.startsWith("sha256:") && DIGEST.test(value.slice(7))) return value.slice(7);
  if (accept.includes("sci") && value.startsWith("sci:sha256:") && DIGEST.test(value.slice(11))) return value.slice(11);
  return null;
}
function digestToId(digest2) {
  return `sha256:${digest2}`;
}
var SCHEMAS = {
  publication: "sci-publication/0.1",
  claim: "sci-key-claim/0.1",
  revocation: "sci-key-revocation/0.1",
  index: "sci-index/0.1",
  archive: "sci-archive/0.1"
};
var KNOWN = new Set(Object.values(SCHEMAS));
function checkRecordSchema(value, expected, requirement, path) {
  if (!isObject(value)) fail("record.not_object", requirement, "Record must be a JSON object", { path });
  const schema = value.get("schema");
  if (typeof schema !== "string") {
    fail("record.schema_missing", requirement, "Record must have a string schema field", { path });
  }
  if (schema !== expected) {
    if (KNOWN.has(schema)) {
      fail("record.wrong_schema", "\xA75.1", `Expected schema ${expected}, found another supported record type`, {
        path,
        observed: schema
      });
    }
    unsupported("record.unsupported_schema", "\xA76", "Unknown schema value", { path, observed: schema });
  }
  return value;
}
function checkFields(obj, required, optional, requirement, path = "") {
  for (const r of required) {
    if (!obj.has(r)) fail("record.missing_field", requirement, `Missing required field "${r}"`, { path: `${path}/${r}` });
  }
  for (const k of obj.keys()) {
    if (!required.includes(k) && !optional.includes(k)) {
      fail("record.unknown_field", requirement, `Field "${k}" is not permitted`, { path: `${path}/${k}` });
    }
  }
}

// src/paths.ts
var COMPONENT = /^[A-Za-z0-9._-]+$/;
var DEVICE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;
function checkPathSyntax(path, jsonPath = `files/${path}`) {
  check(path.length > 0, "path.empty", "\xA73.1", "Path must not be empty", { path: jsonPath });
  check(path.length <= 255, "path.too_long", "\xA73.1", "Path exceeds 255 ASCII bytes", {
    path: jsonPath,
    observed: path.length
  });
  for (const component of path.split("/")) {
    check(COMPONENT.test(component), "path.component", "\xA73.1", "Path component must be nonempty portable filename characters", {
      path: jsonPath,
      observed: component
    });
    check(
      component !== "." && component !== ".." && !component.endsWith("."),
      "path.dot",
      "\xA73.1",
      "Dot components and trailing periods are prohibited",
      {
        path: jsonPath,
        observed: component
      }
    );
    check(!DEVICE.test(component), "path.device_name", "\xA73.1", "Windows device names are prohibited", {
      path: jsonPath,
      observed: component
    });
  }
}
function isValidManifestPath(path) {
  try {
    checkPathSyntax(path);
    checkRootRule(path, "");
    return true;
  } catch {
    return false;
  }
}
function checkRootRule(path, jsonPath) {
  check(
    path === "sci.json" || path === "README.md" || path === "LICENSE" || path.startsWith("files/"),
    "manifest.path_root",
    "\xA73",
    "Listed paths other than sci.json, README.md, and LICENSE must be under files/",
    { path: jsonPath, observed: path }
  );
}
function checkManifestPaths(paths) {
  const files = /* @__PURE__ */ new Set();
  const directories = /* @__PURE__ */ new Map();
  for (const path of paths) {
    const jsonPath = `files/${path}`;
    checkPathSyntax(path, jsonPath);
    checkRootRule(path, jsonPath);
    const folded = path.toLowerCase();
    if (files.has(folded)) fail("path.case_conflict", "\xA73.1", "Paths conflict without regard to ASCII case", { path: jsonPath });
    files.add(folded);
    const parts = path.split("/");
    for (let n = 1; n < parts.length; n++) {
      const dir = parts.slice(0, n).join("/");
      const lower = dir.toLowerCase();
      const seen = directories.get(lower);
      if (seen !== void 0 && seen !== dir) {
        fail("path.directory_case", "\xA73.1", "Directory path capitalization differs between entries", {
          path: jsonPath,
          observed: dir
        });
      }
      directories.set(lower, dir);
    }
  }
  for (const f of files) {
    if (directories.has(f)) fail("path.file_directory_conflict", "\xA73.1", "A file path also names a directory", { observed: f });
  }
}

// src/manifest.ts
var MAX_SAFE = 9007199254740991n;
function publicationIdOf(manifestBytes) {
  return `sha256:${toHex(sha2562(manifestBytes))}`;
}
function parseManifest(bytes, options = {}) {
  const budget = resolveBudget(options.budget);
  if (bytes.length > budget.maxManifestBytes) {
    incomplete("budget.manifest_bytes", "\xA76", "manifest.json exceeds the local size budget", {
      path: "manifest.json",
      observed: bytes.length
    });
  }
  const value = parseJsonBytes(bytes, { maxDepth: budget.maxJsonDepth, path: "manifest.json" });
  const obj = checkRecordSchema(value, SCHEMAS.publication, "\xA73", "manifest.json");
  checkFields(obj, ["schema", "public_key", "files"], [], "\xA73", "");
  const digest2 = toHex(sha2562(bytes));
  if (options.expectedId !== void 0) {
    const expected = parsePublicationRef(options.expectedId);
    check(expected !== null, "manifest.expected_id_syntax", "\xA76.1", "Expected publication ID is malformed", {
      observed: options.expectedId
    });
    check(expected === digest2, "manifest.id_mismatch", "\xA76.1", "Manifest hash does not match the expected publication ID", {
      observed: `sha256:${digest2}`
    });
  }
  const { jwk, bytes: keyBytes } = parsePublicJwk(obj.get("public_key"), "/public_key");
  const files = obj.get("files");
  if (!isObject(files)) fail("manifest.files_type", "\xA73", "files must be a JSON object", { path: "/files" });
  if (files.size > budget.maxEntries) {
    incomplete("budget.entries", "\xA76", "Manifest lists more files than the local budget", { observed: files.size });
  }
  checkManifestPaths(files.keys());
  check(files.has("sci.json"), "manifest.missing_metadata", "\xA73", "files must list sci.json", { path: "/files" });
  check(files.has("README.md"), "manifest.missing_readme", "\xA73", "files must list README.md", { path: "/files" });
  const entries = /* @__PURE__ */ new Map();
  for (const [path, entry] of files) {
    const p = `/files/${path}`;
    if (!isObject(entry)) fail("manifest.entry_type", "\xA73", "File entry must be an object", { path: p });
    checkFields(entry, ["sha256", "bytes"], [], "\xA73", p);
    const hash = entry.get("sha256");
    check(
      typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash),
      "manifest.entry_sha256",
      "\xA73",
      "sha256 must be 64 lowercase hex characters",
      {
        path: `${p}/sha256`,
        observed: hash
      }
    );
    const n = entry.get("bytes");
    check(
      n instanceof JsonNumber && n.isCanonicalNonnegativeInteger() && n.raw.length <= 16 && BigInt(n.raw) <= MAX_SAFE,
      "manifest.entry_bytes",
      "\xA73",
      "bytes must be a decimal integer 0..9007199254740991 without sign, fraction, exponent, or leading zeros",
      { path: `${p}/bytes`, observed: n instanceof JsonNumber ? n.raw : n }
    );
    entries.set(path, { sha256: hash, bytes: n.value });
  }
  return {
    id: `sha256:${digest2}`,
    digest: digest2,
    schema: SCHEMAS.publication,
    publicKey: jwk,
    publicKeyBytes: keyBytes,
    files: entries,
    bytes
  };
}
function verifyManifest(manifestBytes, signature, options = {}) {
  const manifest = parseManifest(manifestBytes, options);
  verifyEd25519(manifest.publicKeyBytes, manifestBytes, signature, "manifest.json.sig");
  return manifest;
}
function verifyFileBytes(manifest, path, data) {
  const entry = manifest.files.get(path);
  if (!entry) fail("file.not_listed", "\xA76.2", "Requested path is not listed in the manifest", { path });
  check(data.length === entry.bytes, "file.size_mismatch", "\xA76.2", "Retrieved byte count differs from the manifest", {
    path,
    observed: data.length
  });
  check(toHex(sha2562(data)) === entry.sha256, "file.hash_mismatch", "\xA76.2", "Retrieved SHA-256 differs from the manifest", {
    path
  });
}
function zipSizeOf(manifestBytesLength, signatureLength, files) {
  let total = 22 + manifestBytesLength + 76 + 2 * "manifest.json".length + signatureLength + 76 + 2 * "manifest.json.sig".length;
  for (const [path, entry] of files) total += entry.bytes + 76 + 2 * path.length;
  return total;
}

// src/citation.ts
var UNRESERVED = "A-Za-z0-9\\-._~";
var SUB_DELIMS = "!$&'()*+,;=";
var PCT = "%[0-9A-Fa-f]{2}";
var PCHAR = `(?:[${UNRESERVED}${SUB_DELIMS}:@]|${PCT})`;
var REG_NAME = new RegExp(`^(?:[${UNRESERVED}${SUB_DELIMS}]|${PCT})+$`);
var PATH_ABEMPTY = new RegExp(`^(?:/${PCHAR}*)*$`);
var QUERY_OR_FRAGMENT = new RegExp(`^(?:${PCHAR}|[/?])*$`);
var DEC_OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])";
var IPV4 = new RegExp(`^${DEC_OCTET}\\.${DEC_OCTET}\\.${DEC_OCTET}\\.${DEC_OCTET}$`);
var IPVFUTURE = new RegExp(`^v[0-9A-Fa-f]+\\.[${UNRESERVED}${SUB_DELIMS}:]+$`);
function isIpv6(s) {
  let body = s;
  let groupsNeeded = 8;
  const lastColon = body.lastIndexOf(":");
  if (lastColon >= 0 && body.slice(lastColon + 1).includes(".")) {
    if (!IPV4.test(body.slice(lastColon + 1))) return false;
    body = `${body.slice(0, lastColon + 1)}0`;
    groupsNeeded = 7;
  }
  const h16 = /^[0-9A-Fa-f]{1,4}$/;
  const double = body.indexOf("::");
  if (double !== body.lastIndexOf("::")) return false;
  if (double < 0) {
    const parts = body.split(":");
    return parts.length === groupsNeeded && parts.every((p) => h16.test(p));
  }
  const head = body.slice(0, double);
  const tail = body.slice(double + 2);
  const hp = head === "" ? [] : head.split(":");
  const tp = tail === "" ? [] : tail.split(":");
  if (![...hp, ...tp].every((p) => h16.test(p))) return false;
  return hp.length + tp.length <= groupsNeeded - 1;
}
function isHttpUri(value) {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/s.exec(value);
  if (!m) return false;
  const scheme = (m[1] ?? "").toLowerCase();
  if (scheme !== "http" && scheme !== "https") return false;
  const authority = m[2] ?? "";
  const path = m[3] ?? "";
  const query = m[4];
  const fragment = m[5];
  if (authority.includes("@")) return false;
  let host = authority;
  let port;
  if (authority.startsWith("[")) {
    const close = authority.indexOf("]");
    if (close < 0) return false;
    host = authority.slice(0, close + 1);
    const rest = authority.slice(close + 1);
    if (rest !== "") {
      if (!rest.startsWith(":")) return false;
      port = rest.slice(1);
    }
    const inner = host.slice(1, -1);
    if (!isIpv6(inner) && !IPVFUTURE.test(inner)) return false;
  } else {
    const colon = authority.lastIndexOf(":");
    if (colon >= 0) {
      host = authority.slice(0, colon);
      port = authority.slice(colon + 1);
    }
    if (host === "" || !REG_NAME.test(host)) return false;
  }
  if (port !== void 0 && !/^[0-9]*$/.test(port)) return false;
  if (!PATH_ABEMPTY.test(path)) return false;
  if (query !== void 0 && !QUERY_OR_FRAGMENT.test(query)) return false;
  if (fragment !== void 0 && !QUERY_OR_FRAGMENT.test(fragment)) return false;
  return true;
}
function isAbsoluteHttpUrl(value) {
  return isHttpUri(value) && !value.includes("#");
}
function percentDecodeUtf8(s) {
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 37) {
      const h = s.slice(i + 1, i + 3);
      if (!/^[0-9A-Fa-f]{2}$/.test(h)) return null;
      bytes.push(Number.parseInt(h, 16));
      i += 2;
    } else if (c < 128) {
      bytes.push(c);
    } else {
      return null;
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}
var DOI_KEEP = new RegExp(`^[${UNRESERVED}${SUB_DELIMS}:@/]$`);
function encodeDoiName(name) {
  let out = "";
  for (const ch of name) {
    if (DOI_KEEP.test(ch)) out += ch;
    else for (const b of utf8Encode(ch)) out += `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}
function parseDoiUri(value) {
  if (!value.startsWith("doi:")) return null;
  const encoded = value.slice(4);
  if (!new RegExp(`^(?:${PCHAR}|/)+$`).test(encoded)) return null;
  const name = percentDecodeUtf8(encoded);
  if (name === null) return null;
  const m = /^10\.[0-9]+(?:\.[0-9]+)*\/(.+)$/s.exec(name);
  if (!m) return null;
  for (const ch of name) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp <= 32 || cp >= 127 && cp <= 159 || /\s/u.test(ch)) return null;
  }
  return name;
}
function doiKey(name) {
  return `doi:${encodeDoiName(name.replace(/[A-Z]/g, (c) => c.toLowerCase()))}`;
}
function parseCitationTarget(target) {
  const sci = /^sci:sha256:([0-9a-f]{64})$/.exec(target);
  if (sci) return { kind: "sci", target, value: sci[1] ?? "", key: target };
  if (target.startsWith("doi:")) {
    const name = parseDoiUri(target);
    return name === null ? null : { kind: "doi", target, value: name, key: doiKey(name) };
  }
  if (isHttpUri(target)) return { kind: "url", target, value: target, key: target };
  return null;
}
function citationTargetKey(target) {
  return parseCitationTarget(target)?.key ?? null;
}

// src/text.ts
function isUnicodeAssignable(cp) {
  if (cp === 9 || cp === 10 || cp === 13) return true;
  if (cp < 32) return false;
  if (cp <= 126) return true;
  if (cp < 160) return false;
  if (cp <= 55295) return true;
  if (cp < 57344) return false;
  if (cp <= 64975) return true;
  if (cp < 65008) return false;
  if (cp > 1114111) return false;
  return (cp & 65534) !== 65534;
}
function codePointLength(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 55296 && c <= 56319 && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 56320 && d <= 57343) i++;
    }
    n++;
  }
  return n;
}
function checkText(value, rule = {}) {
  const requirement = rule.requirement ?? "\xA74.2";
  const path = rule.path;
  let count = 0;
  let nonblank = false;
  for (let i = 0; i < value.length; i++) {
    let cp = value.charCodeAt(i);
    if (cp >= 55296 && cp <= 56319 && i + 1 < value.length) {
      const d = value.charCodeAt(i + 1);
      if (d >= 56320 && d <= 57343) {
        cp = 65536 + (cp - 55296 << 10) + (d - 56320);
        i++;
      }
    }
    count++;
    if (cp === 9 || cp === 10 || cp === 13) {
      if (!rule.controls) {
        fail("text.forbidden_control", requirement, "TAB, LF, and CR are not permitted in this field", {
          path,
          observed: `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`
        });
      }
      continue;
    }
    if (!isUnicodeAssignable(cp)) {
      fail("text.not_assignable", requirement, "Text contains a character outside RFC 9839 Unicode Assignables", {
        path,
        observed: `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`
      });
    }
    if (cp !== 32) nonblank = true;
  }
  if (rule.nonblank) check(nonblank, "text.blank", requirement, "Text must be nonblank", { path });
  if (rule.maxCodePoints !== void 0) {
    check(count <= rule.maxCodePoints, "text.too_long", requirement, `Text exceeds ${rule.maxCodePoints} code points`, {
      path,
      observed: count
    });
  }
}
function checkTextFile(bytes, kind) {
  const text = utf8DecodeStrict(bytes, "\xA74.2", kind);
  checkText(text, {
    controls: true,
    nonblank: kind === "README.md",
    path: kind,
    requirement: kind === "README.md" ? "\xA72, \xA74.2" : "\xA74.2"
  });
  return text;
}

// src/metadata.ts
var CITATION_RELATIONS = ["uses", "reviews", "supports", "challenges", "supersedes"];
function checkAllStrings(v, path) {
  if (typeof v === "string") checkText(v, { controls: true, path });
  else if (isArray(v)) {
    for (let i = 0; i < v.length; i++) checkAllStrings(v[i], `${path}/${i}`);
  } else if (isObject(v)) {
    for (const [k, x] of v) {
      checkText(k, { controls: false, path: `${path}/${k}` });
      checkAllStrings(x, `${path}/${k}`);
    }
  }
}
function str(v, path, max, controls = false) {
  if (typeof v !== "string") fail("metadata.type", "\xA74", "Expected a string", { path, observed: v });
  checkText(v, { controls, nonblank: true, maxCodePoints: max, path });
  return v;
}
function arr(obj, key, max) {
  if (!obj.has(key)) return void 0;
  const a = obj.get(key);
  if (!isArray(a)) fail("metadata.type", "\xA74", `${key} must be an array`, { path: `/${key}` });
  if (max !== void 0) {
    check(a.length <= max, "metadata.array_length", "\xA74", `${key} has more than ${max} items`, {
      path: `/${key}`,
      observed: a.length
    });
  }
  return a;
}
function validateMetadata(value, files) {
  if (!isObject(value)) fail("metadata.not_object", "\xA74", "sci.json must be a JSON object");
  checkAllStrings(value, "");
  checkFields(value, ["title", "abstract"], ["categories", "keywords", "display", "citations"], "\xA74");
  const title = str(value.get("title"), "/title", 200);
  const abstract = str(value.get("abstract"), "/abstract", 2500, true);
  const keywordsRaw = arr(value, "keywords", 20);
  const keywords = keywordsRaw?.map((k, i) => str(k, `/keywords/${i}`, 64));
  const categoriesRaw = arr(value, "categories", 3);
  const seenCategories = /* @__PURE__ */ new Set();
  const categories = categoriesRaw?.map((c, i) => {
    const p = `/categories/${i}`;
    if (!isObject(c)) fail("metadata.type", "\xA74.1", "Category must be an object", { path: p });
    checkFields(c, ["scheme", "code"], [], "\xA74.1", p);
    const scheme = c.get("scheme");
    check(
      typeof scheme === "string" && /^[a-z][a-z0-9.-]{0,63}$/.test(scheme),
      "metadata.category_scheme",
      "\xA74.1",
      "Invalid category scheme",
      {
        path: `${p}/scheme`,
        observed: scheme
      }
    );
    const code = str(c.get("code"), `${p}/code`, 128);
    const pair = JSON.stringify([scheme, code]);
    check(!seenCategories.has(pair), "metadata.category_duplicate", "\xA74.1", "Duplicate (scheme, code) pair", { path: p });
    seenCategories.add(pair);
    return { scheme, code };
  });
  const displayRaw = arr(value, "display", void 0);
  const seenDisplay = /* @__PURE__ */ new Set();
  const display = displayRaw?.map((d, i) => {
    const p = `/display/${i}`;
    if (!isObject(d)) fail("metadata.type", "\xA74.3", "Display item must be an object", { path: p });
    checkFields(d, ["path"], ["caption"], "\xA74.3", p);
    const path = d.get("path");
    check(
      typeof path === "string" && path.startsWith("files/") && files.has(path),
      "metadata.display_path",
      "\xA74.3",
      "Display path must exactly match an entry under files/ in the manifest",
      { path: `${p}/path`, observed: path }
    );
    check(!seenDisplay.has(path), "metadata.display_duplicate", "\xA74.3", "Display paths must be distinct", {
      path: `${p}/path`,
      observed: path
    });
    seenDisplay.add(path);
    if (d.has("caption")) return { path, caption: str(d.get("caption"), `${p}/caption`, 2e3) };
    return { path };
  });
  const citationsRaw = arr(value, "citations", 1e3);
  const citations = citationsRaw?.map((c, i) => {
    const p = `/citations/${i}`;
    if (!isObject(c)) fail("metadata.type", "\xA74.4", "Citation must be an object", { path: p });
    checkFields(c, ["target"], ["relations", "reason"], "\xA74.4", p);
    const target = c.get("target");
    if (typeof target !== "string") fail("metadata.type", "\xA74.4", "target must be a string", { path: `${p}/target` });
    const parsed = parseCitationTarget(target);
    if (!parsed)
      fail("metadata.citation_target", "\xA74.4", "Citation target uses none of the permitted forms", {
        path: `${p}/target`,
        observed: target
      });
    let relations;
    if (c.has("relations")) {
      const r = c.get("relations");
      if (!isArray(r)) fail("metadata.type", "\xA74.4", "relations must be an array", { path: `${p}/relations` });
      const seen = /* @__PURE__ */ new Set();
      relations = r.map((x, j) => {
        check(
          typeof x === "string" && CITATION_RELATIONS.includes(x),
          "metadata.citation_relation",
          "\xA74.4",
          "Unknown relation",
          {
            path: `${p}/relations/${j}`,
            observed: x
          }
        );
        check(!seen.has(x), "metadata.citation_relation_duplicate", "\xA74.4", "Relations must be distinct", { path: `${p}/relations/${j}` });
        seen.add(x);
        return x;
      });
    }
    const out = {
      target,
      targetKey: parsed.key,
      targetKind: parsed.kind,
      ...relations !== void 0 ? { relations } : {},
      ...c.has("reason") ? { reason: str(c.get("reason"), `${p}/reason`, 1e3, true) } : {}
    };
    return out;
  });
  return {
    title,
    abstract,
    ...categories !== void 0 ? { categories } : {},
    ...keywords !== void 0 ? { keywords } : {},
    ...display !== void 0 ? { display } : {},
    ...citations !== void 0 ? { citations } : {}
  };
}
function parseMetadata(bytes, files, budget) {
  const b = resolveBudget(budget);
  if (bytes.length > b.maxMetadataBytes) {
    incomplete("budget.metadata_bytes", "\xA76", "sci.json exceeds the local size budget", { path: "sci.json", observed: bytes.length });
  }
  return validateMetadata(parseJsonBytes(bytes, { maxDepth: b.maxJsonDepth, path: "sci.json" }), files);
}

// src/png.ts
var DISPLAY_LIMITS = Object.freeze({
  bytes: 2097152,
  pixels: 8e6,
  dimension: 8192
});
var SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
var FORBIDDEN = /* @__PURE__ */ new Set(["acTL", "fcTL", "fdAT"]);
function isDisplayCandidate(path, bytes) {
  return path.slice(-4).toLowerCase() === ".png" && bytes <= DISPLAY_LIMITS.bytes;
}
var PngStructure = class {
  stage = "signature";
  pending = new Uint8Array(16);
  filled = 0;
  skip = 0;
  failed = false;
  update(chunk) {
    let offset = 0;
    while (offset < chunk.length && !this.failed) {
      if (this.skip > 0) {
        const step = Math.min(this.skip, chunk.length - offset);
        this.skip -= step;
        offset += step;
      } else if (this.stage === "ended") {
        this.failed = true;
      } else {
        const needed = this.stage === "header" ? 16 : 8;
        const step = Math.min(needed - this.filled, chunk.length - offset);
        this.pending.set(chunk.subarray(offset, offset + step), this.filled);
        this.filled += step;
        offset += step;
        if (this.filled === needed) {
          this.filled = 0;
          this.consume();
        }
      }
    }
  }
  consume() {
    const bytes = this.pending;
    if (this.stage === "signature") {
      this.failed = SIGNATURE.some((value, index) => bytes[index] !== value);
      this.stage = "header";
      return;
    }
    const view = new DataView(bytes.buffer);
    const size = view.getUint32(0);
    const kind = String.fromCharCode(...bytes.subarray(4, 8));
    if (FORBIDDEN.has(kind)) {
      this.failed = true;
    } else if (this.stage === "header") {
      const width = view.getUint32(8);
      const height = view.getUint32(12);
      const limits = DISPLAY_LIMITS;
      this.failed = kind !== "IHDR" || size !== 13 || width < 1 || height < 1 || width > limits.dimension || height > limits.dimension || width * height > limits.pixels;
      this.stage = "chunks";
      this.skip = size - 8 + 4;
    } else if (kind === "IHDR") {
      this.failed = true;
    } else if (kind === "IEND") {
      this.failed = size !== 0;
      this.stage = "ended";
      this.skip = 4;
    } else {
      this.skip = size + 4;
    }
  }
  /** True if the bytes received so far are one complete file that passes the checks. */
  get ok() {
    return !this.failed && this.stage === "ended" && this.skip === 0 && this.filled === 0;
  }
};

// src/source.ts
function checkRange(size, offset, length) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset > size - length) {
    throw new RangeError(`read out of bounds: offset ${offset}, length ${length}, size ${size}`);
  }
}
function bytesSource(bytes) {
  return {
    size: bytes.length,
    read(offset, length) {
      checkRange(bytes.length, offset, length);
      return Promise.resolve(bytes.subarray(offset, offset + length));
    }
  };
}
function blobSource(blob) {
  return {
    size: blob.size,
    async read(offset, length) {
      checkRange(blob.size, offset, length);
      const buf2 = new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
      if (buf2.length !== length) throw new RangeError("short read from Blob");
      return buf2;
    }
  };
}
async function readAll(source) {
  return source.read(0, source.size);
}
function verificationSource(source) {
  const blockBytes = 4 * 1024 * 1024;
  const blocks = /* @__PURE__ */ new Map();
  const block = async (start) => {
    let bytes = blocks.get(start);
    if (!bytes) {
      if (blocks.size >= 2) blocks.delete(blocks.keys().next().value);
      bytes = await source.read(start, Math.min(blockBytes, source.size - start));
      if (bytes.length !== Math.min(blockBytes, source.size - start)) throw new RangeError("short block read");
    }
    blocks.delete(start);
    blocks.set(start, bytes);
    return bytes;
  };
  return {
    size: source.size,
    async read(offset, length) {
      checkRange(source.size, offset, length);
      if (length === 0) return new Uint8Array(0);
      const out = new Uint8Array(length);
      for (let copied = 0; copied < length; ) {
        const position = offset + copied;
        const start = Math.floor(position / blockBytes) * blockBytes;
        const bytes = await block(start);
        const n = Math.min(length - copied, bytes.length - (position - start));
        out.set(bytes.subarray(position - start, position - start + n), copied);
        copied += n;
      }
      return out;
    }
  };
}

// src/zip.ts
var LOCAL_HEADER_SIG = 67324752;
var CENTRAL_HEADER_SIG = 33639248;
var EOCD_SIG = 101010256;
var DOS_DATE = 33;
var REQ2 = "\xA72.2";
async function readSource(source, offset, length) {
  try {
    const data = await source.read(offset, length);
    if (data.length !== length) incomplete("transport.short_read", "\xA76", "Byte source returned a short read", { observed: data.length });
    return data;
  } catch (error) {
    if (error instanceof SciError) throw error;
    return incomplete("transport.read_failed", "\xA76", `Could not read input: ${error instanceof Error ? error.message : String(error)}`);
  }
}
function decodeAsciiName(bytes, path) {
  let s = "";
  for (const b of bytes) {
    check(b >= 32 && b < 127, "zip.name_not_ascii", REQ2, "ZIP filename must be printable ASCII", { path });
    s += String.fromCharCode(b);
  }
  return s;
}
async function readZipDirectory(source, maxEntries = 65535) {
  const size = source.size;
  check(Number.isSafeInteger(size) && size >= 22, "zip.too_short", REQ2, "Input is too short to be a ZIP", { observed: size });
  check(size <= 4294967295 + 22, "zip.too_large", REQ2, "Input exceeds classic ZIP limits", { observed: size });
  const eocd = await readSource(source, size - 22, 22);
  check(
    u32le(eocd, 0) === EOCD_SIG,
    "zip.eocd_signature",
    REQ2,
    "The last 22 bytes must be the end-of-central-directory record (no comment or trailing bytes)"
  );
  const disk = u16le(eocd, 4);
  const cdDisk = u16le(eocd, 6);
  const nDisk = u16le(eocd, 8);
  const nTotal = u16le(eocd, 10);
  const cdSize = u32le(eocd, 12);
  const cdOffset = u32le(eocd, 16);
  const commentLen = u16le(eocd, 20);
  check(disk === 0 && cdDisk === 0, "zip.disk_number", REQ2, "Disk-number fields must be zero");
  check(commentLen === 0, "zip.comment", REQ2, "ZIP comment must be empty");
  check(nDisk === nTotal, "zip.entry_count", REQ2, "EOCD entry counts must agree", { observed: `${nDisk}/${nTotal}` });
  check(nTotal !== 65535 && cdSize !== 4294967295 && cdOffset !== 4294967295, "zip.zip64", REQ2, "ZIP64 sentinel values are prohibited");
  check(cdOffset + cdSize === size - 22, "zip.central_extent", REQ2, "Central directory must end exactly at the EOCD record", {
    observed: `${cdOffset}+${cdSize}`
  });
  if (nTotal > maxEntries) incomplete("budget.entries", "\xA76", "ZIP has more entries than the local budget", { observed: nTotal });
  check(
    cdSize >= nTotal * 46 && cdSize <= nTotal * (46 + 255),
    "zip.central_size",
    REQ2,
    "Central directory size is inconsistent with its entry count"
  );
  const cd = await readSource(source, cdOffset, cdSize);
  const entries = [];
  let pos = 0;
  let expectedLocal = 0;
  for (let i = 0; i < nTotal; i++) {
    const p = `central[${i}]`;
    check(pos + 46 <= cd.length, "zip.central_bounds", REQ2, "Central header exceeds the central directory", { path: p });
    check(u32le(cd, pos) === CENTRAL_HEADER_SIG, "zip.central_signature", REQ2, "Bad central file header signature", { path: p });
    check(u16le(cd, pos + 4) === 10, "zip.version_made_by", REQ2, "version made by must be 0x000A", {
      path: p,
      observed: u16le(cd, pos + 4)
    });
    check(u16le(cd, pos + 6) === 10, "zip.version_needed", REQ2, "version needed to extract must be 10", { path: p });
    check(u16le(cd, pos + 8) === 0, "zip.flags", REQ2, "General-purpose flags must be zero", { path: p });
    check(u16le(cd, pos + 10) === 0, "zip.method", REQ2, "Compression method must be 0 (stored)", { path: p });
    check(u16le(cd, pos + 12) === 0, "zip.time", REQ2, "Last-modification time must be 0x0000", { path: p });
    check(u16le(cd, pos + 14) === DOS_DATE, "zip.date", REQ2, "Last-modification date must be 0x0021", { path: p });
    const crc = u32le(cd, pos + 16);
    const csize = u32le(cd, pos + 20);
    const usize = u32le(cd, pos + 24);
    const nameLen = u16le(cd, pos + 28);
    const extraLen = u16le(cd, pos + 30);
    const commentLength = u16le(cd, pos + 32);
    const diskStart = u16le(cd, pos + 34);
    const internal = u16le(cd, pos + 36);
    const external = u32le(cd, pos + 38);
    const localOffset = u32le(cd, pos + 42);
    check(csize === usize, "zip.sizes", REQ2, "Compressed and uncompressed sizes must be equal", { path: p });
    check(csize !== 4294967295 && localOffset !== 4294967295, "zip.zip64", REQ2, "ZIP64 sentinel values are prohibited", { path: p });
    check(extraLen === 0 && commentLength === 0, "zip.extra_or_comment", REQ2, "Extra fields and comments must be empty", { path: p });
    check(diskStart === 0, "zip.disk_number", REQ2, "Disk-number fields must be zero", { path: p });
    check(internal === 0 && external === 0, "zip.attributes", REQ2, "Internal and external attributes must be zero", { path: p });
    check(nameLen > 0 && pos + 46 + nameLen <= cd.length, "zip.central_bounds", REQ2, "Central filename exceeds the central directory", {
      path: p
    });
    const name = decodeAsciiName(cd.subarray(pos + 46, pos + 46 + nameLen), p);
    check(localOffset === expectedLocal, "zip.local_offset", REQ2, "Central entry must point to the start of its consecutive local header", {
      path: name,
      observed: localOffset
    });
    const dataOffset = localOffset + 30 + nameLen;
    entries.push({ index: i, name, crc32: crc, size: csize, localOffset, dataOffset });
    expectedLocal = dataOffset + csize;
    check(expectedLocal <= cdOffset, "zip.local_extent", REQ2, "Local entries overlap the central directory", { path: name });
    pos += 46 + nameLen;
  }
  check(pos === cd.length, "zip.central_unaccounted", REQ2, "Central directory contains unaccounted bytes");
  check(
    expectedLocal === cdOffset,
    "zip.local_unaccounted",
    REQ2,
    "Bytes between local entries and the central directory are unaccounted for"
  );
  return { size, centralOffset: cdOffset, centralSize: cdSize, entries, centralBytes: cd, eocdBytes: eocd };
}
function locateZipEntry(dir, name) {
  const e = dir.entries.find((x) => x.name === name);
  if (!e) return void 0;
  return { name, headerOffset: e.localOffset, dataOffset: e.dataOffset, end: e.dataOffset + e.size, size: e.size, crc32: e.crc32 };
}
function checkLocalHeader(header2, entry) {
  const p = entry.name;
  const nameLen = entry.dataOffset - entry.localOffset - 30;
  check(header2.length === 30 + nameLen, "zip.local_bounds", REQ2, "Local header is truncated", { path: p });
  check(u32le(header2, 0) === LOCAL_HEADER_SIG, "zip.local_signature", REQ2, "Bad local file header signature", { path: p });
  check(u16le(header2, 4) === 10, "zip.local_mismatch", REQ2, "Local version needed must be 10", { path: p });
  check(u16le(header2, 6) === 0, "zip.local_mismatch", REQ2, "Local flags must be zero", { path: p });
  check(u16le(header2, 8) === 0, "zip.local_mismatch", REQ2, "Local method must be 0", { path: p });
  check(u16le(header2, 10) === 0 && u16le(header2, 12) === DOS_DATE, "zip.local_mismatch", REQ2, "Local time/date must be canonical", {
    path: p
  });
  check(u32le(header2, 14) === entry.crc32, "zip.local_mismatch", REQ2, "Local CRC-32 differs from central", { path: p });
  check(
    u32le(header2, 18) === entry.size && u32le(header2, 22) === entry.size,
    "zip.local_mismatch",
    REQ2,
    "Local sizes differ from central",
    { path: p }
  );
  check(u16le(header2, 26) === nameLen, "zip.local_mismatch", REQ2, "Local filename length differs from central", { path: p });
  check(u16le(header2, 28) === 0, "zip.extra_or_comment", REQ2, "Local extra field must be empty", { path: p });
  const nameBytes = asciiBytes(entry.name);
  for (let i = 0; i < nameLen; i++) {
    check(header2[30 + i] === nameBytes[i], "zip.local_mismatch", REQ2, "Local filename differs from central", { path: p });
  }
}
async function streamZipEntry(source, entry, options = {}) {
  const header2 = await readSource(source, entry.localOffset, entry.dataOffset - entry.localOffset);
  checkLocalHeader(header2, entry);
  for (const h of options.archiveHashers ?? []) h.update(header2);
  const crc = new Crc32();
  const chunk = options.chunkBytes ?? 1024 * 1024;
  for (let off = 0; off < entry.size; off += chunk) {
    const n = Math.min(chunk, entry.size - off);
    const data = await readSource(source, entry.dataOffset + off, n);
    crc.update(data);
    for (const h of options.hashers ?? []) h.update(data);
    for (const h of options.archiveHashers ?? []) h.update(data);
    options.onChunk?.(data);
  }
  check(crc.value() === entry.crc32, "zip.crc_mismatch", REQ2, "CRC-32 does not match the entry data", { path: entry.name });
}
async function readZipEntry(source, entry, chunkBytes) {
  const out = new Uint8Array(entry.size);
  let o = 0;
  await streamZipEntry(source, entry, {
    ...chunkBytes !== void 0 ? { chunkBytes } : {},
    onChunk(c) {
      out.set(c, o);
      o += c.length;
    }
  });
  return out;
}
function checkZipInventory(entries, listed) {
  const names = entries.map((e) => e.name);
  check(
    names[0] === "manifest.json" && names[1] === "manifest.json.sig",
    "zip.first_entries",
    REQ2,
    "First entries must be manifest.json then manifest.json.sig"
  );
  const expected = [...listed].sort(compareAscii);
  const actual = names.slice(2);
  const seen = /* @__PURE__ */ new Set();
  for (const n of names) {
    check(!seen.has(n), "zip.duplicate_entry", REQ2, "Duplicate ZIP entry", { path: n });
    seen.add(n);
  }
  const listedSet = new Set(expected);
  for (const n of actual)
    check(listedSet.has(n), "bundle.unlisted_file", "\xA73, \xA76.4", "ZIP contains an entry not listed in the manifest", { path: n });
  for (const n of expected) check(seen.has(n), "bundle.missing_file", "\xA73, \xA76.4", "ZIP is missing a listed file", { path: n });
  for (let i = 0; i < expected.length; i++) {
    check(actual[i] === expected[i], "zip.entry_order", REQ2, "Listed files must appear in ascending ASCII order", { path: actual[i] });
  }
}
function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
function crcOf(data) {
  const c = new Crc32();
  c.update(data);
  return c.value();
}
function header(sig, fields) {
  const len = 4 + fields.reduce((n, [, w]) => n + w, 0);
  const out = new Uint8Array(len);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, sig, true);
  let o = 4;
  for (const [v, w] of fields) {
    if (w === 2) dv.setUint16(o, v, true);
    else dv.setUint32(o, v >>> 0, true);
    o += w;
  }
  return out;
}
function* canonicalZipChunks(entries) {
  check(entries.length < 65535, "zip.entry_count", REQ2, "Too many entries for classic ZIP");
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = asciiBytes(e.name);
    const crc = crcOf(e.data);
    const n = e.data.length;
    check(n < 4294967295 && offset < 4294967295, "zip.too_large", REQ2, "Entry exceeds classic ZIP limits", { path: e.name });
    const local = header(LOCAL_HEADER_SIG, [
      [10, 2],
      [0, 2],
      [0, 2],
      [0, 2],
      [DOS_DATE, 2],
      [crc, 4],
      [n, 4],
      [n, 4],
      [name.length, 2],
      [0, 2]
    ]);
    const central = header(CENTRAL_HEADER_SIG, [
      [10, 2],
      [10, 2],
      [0, 2],
      [0, 2],
      [0, 2],
      [DOS_DATE, 2],
      [crc, 4],
      [n, 4],
      [n, 4],
      [name.length, 2],
      [0, 2],
      [0, 2],
      [0, 2],
      [0, 2],
      [0, 4],
      [offset, 4]
    ]);
    centrals.push(central, name);
    yield local;
    yield name;
    yield e.data;
    offset += local.length + name.length + n;
  }
  let cdSize = 0;
  for (const c of centrals) {
    cdSize += c.length;
    yield c;
  }
  check(offset < 4294967295, "zip.too_large", REQ2, "Archive exceeds classic ZIP limits");
  yield header(EOCD_SIG, [
    [0, 2],
    [0, 2],
    [entries.length, 2],
    [entries.length, 2],
    [cdSize, 4],
    [offset, 4],
    [0, 2]
  ]);
}
function canonicalZipEntries(manifestBytes, signature, files) {
  const out = [
    { name: "manifest.json", data: manifestBytes },
    { name: "manifest.json.sig", data: signature }
  ];
  for (const name of [...files.keys()].sort(compareAscii)) {
    const data = files.get(name);
    if (!data) fail("zip.missing_input", REQ2, "Missing data for entry", { path: name });
    out.push({ name, data });
  }
  return out;
}
function buildCanonicalZip(manifestBytes, signature, files) {
  const chunks = [...canonicalZipChunks(canonicalZipEntries(manifestBytes, signature, files))];
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
async function readZipEntriesSpan(source, entries) {
  const first = entries[0];
  const last = entries[entries.length - 1];
  if (!first || !last) return [];
  for (let i = 1; i < entries.length; i++) {
    const prev = entries[i - 1];
    check(entries[i].localOffset === prev.dataOffset + prev.size, "zip.span", REQ2, "Entries are not consecutive");
  }
  const span = await readSource(source, first.localOffset, last.dataOffset + last.size - first.localOffset);
  return entries.map((e) => {
    const rel = e.localOffset - first.localOffset;
    checkLocalHeader(span.subarray(rel, rel + (e.dataOffset - e.localOffset)), e);
    const data = span.subarray(rel + (e.dataOffset - e.localOffset), rel + (e.dataOffset - e.localOffset) + e.size);
    const crc = new Crc32();
    crc.update(data);
    check(crc.value() === e.crc32, "zip.crc_mismatch", REQ2, "CRC-32 does not match the entry data", { path: e.name });
    return data;
  });
}

// src/bundle.ts
var BASELINE_LICENSE_SHA256 = "8ccfd5fdaa93e5e71dc8812bf11e0a7198bd0a534fa64b8970fd2de58e6c2478";
var APPROVED_LICENSE_SHA256 = [BASELINE_LICENSE_SHA256];
var BASELINE_LIMITS = Object.freeze({
  zipBytes: 67108864,
  files: 1e3,
  displayItems: 3,
  manifestBytes: 262144,
  metadataBytes: 65536,
  readmeBytes: 1048576
});
function evaluateBaseline(input) {
  const unmet = [];
  if (input.zipBytes > BASELINE_LIMITS.zipBytes) unmet.push("zip_bytes");
  if (input.fileCount > BASELINE_LIMITS.files) unmet.push("files");
  if (input.displayItems > BASELINE_LIMITS.displayItems) unmet.push("display_items");
  if (input.manifestBytes > BASELINE_LIMITS.manifestBytes) unmet.push("manifest_bytes");
  if (input.metadataBytes > BASELINE_LIMITS.metadataBytes) unmet.push("metadata_bytes");
  if (input.readmeBytes > BASELINE_LIMITS.readmeBytes) unmet.push("readme_bytes");
  if (!input.displayFilesOk) unmet.push("display_files");
  if (input.licenseSha256 === void 0 || !APPROVED_LICENSE_SHA256.includes(input.licenseSha256)) unmet.push("license");
  return { baseline: unmet.length === 0, unmet };
}
var TEXT_FILES = /* @__PURE__ */ new Set(["sci.json", "README.md", "LICENSE"]);
function pngSink(png, path, bytes) {
  if (!isDisplayCandidate(path, bytes)) return [];
  const structure = new PngStructure();
  png.set(path, structure);
  return [structure];
}
function finishMetadata(manifest, signature, retained, png, budget, zipSha256) {
  const metadataBytes = retained.get("sci.json");
  const readmeBytes = retained.get("README.md");
  if (!metadataBytes || !readmeBytes) fail("bundle.missing_file", "\xA76.3", "sci.json and README.md are required");
  const metadata = parseMetadata(metadataBytes, manifest.files, budget);
  if (readmeBytes.length > budget.maxTextBytes) incomplete("budget.text_bytes", "\xA76", "README.md exceeds the local text budget");
  const readme = checkTextFile(readmeBytes, "README.md");
  const licenseBytes = retained.get("LICENSE");
  let license;
  if (licenseBytes) {
    if (licenseBytes.length > budget.maxTextBytes) incomplete("budget.text_bytes", "\xA76", "LICENSE exceeds the local text budget");
    license = checkTextFile(licenseBytes, "LICENSE");
  }
  const zipBytes = zipSizeOf(manifest.bytes.length, signature.length, manifest.files);
  const baseline = evaluateBaseline({
    zipBytes,
    fileCount: manifest.files.size,
    displayItems: metadata.display?.length ?? 0,
    manifestBytes: manifest.bytes.length,
    metadataBytes: metadataBytes.length,
    readmeBytes: readmeBytes.length,
    licenseSha256: licenseBytes ? toHex(sha2562(licenseBytes)) : void 0,
    displayFilesOk: (metadata.display ?? []).every((item) => png.get(item.path)?.ok === true)
  });
  return {
    manifest,
    signature,
    metadata,
    metadataBytes,
    readme,
    ...license !== void 0 ? { license } : {},
    baseline,
    zipBytes,
    ...zipSha256 !== void 0 ? { zipSha256 } : {},
    files: retained
  };
}
async function verifyZipBundle(input, options = {}) {
  const source = input instanceof Uint8Array ? bytesSource(input) : input;
  const budget = resolveBudget(options.budget);
  if (source.size > budget.maxTotalBytes) {
    incomplete("budget.total_bytes", "\xA76", "Bundle exceeds the local verification budget", { observed: source.size });
  }
  const dir = await readZipDirectory(source, budget.maxEntries);
  const [m, s] = dir.entries;
  check(
    m?.name === "manifest.json" && s?.name === "manifest.json.sig",
    "zip.first_entries",
    "\xA72.2",
    "First entries must be manifest.json then manifest.json.sig"
  );
  if (m.size > budget.maxManifestBytes) incomplete("budget.manifest_bytes", "\xA76", "manifest.json exceeds the local size budget");
  check(s.size === 64, "signature.length", "\xA73", "manifest.json.sig must be exactly 64 bytes", { observed: s.size });
  const zipHash = createSha256();
  const collect = async (entry, hashers = []) => {
    const out = new Uint8Array(entry.size);
    let o = 0;
    await streamZipEntry(source, entry, {
      chunkBytes: budget.chunkBytes,
      hashers,
      archiveHashers: [zipHash],
      onChunk(c) {
        out.set(c, o);
        o += c.length;
      }
    });
    return out;
  };
  const manifestBytes = await collect(m);
  const signature = await collect(s);
  const manifest = verifyManifest(manifestBytes, signature, { expectedId: options.expectedId, budget });
  checkZipInventory(dir.entries, manifest.files.keys());
  const retained = /* @__PURE__ */ new Map();
  const png = /* @__PURE__ */ new Map();
  for (const entry of dir.entries.slice(2)) {
    const listed = manifest.files.get(entry.name);
    if (!listed) fail("bundle.unlisted_file", "\xA76.4", "Unlisted entry", { path: entry.name });
    check(entry.size === listed.bytes, "file.size_mismatch", "\xA76.2", "Entry size differs from the manifest", {
      path: entry.name,
      observed: entry.size
    });
    const keep = TEXT_FILES.has(entry.name) || (options.retain?.(entry.name) ?? false);
    if (keep && TEXT_FILES.has(entry.name)) {
      const limit = entry.name === "sci.json" ? budget.maxMetadataBytes : budget.maxTextBytes;
      if (entry.size > limit) incomplete("budget.text_bytes", "\xA76", `${entry.name} exceeds the local budget`, { path: entry.name });
    }
    const h = createSha256();
    const sinks = [h, ...pngSink(png, entry.name, listed.bytes)];
    if (keep) {
      retained.set(entry.name, await collect(entry, sinks));
    } else {
      await streamZipEntry(source, entry, { chunkBytes: budget.chunkBytes, hashers: sinks, archiveHashers: [zipHash] });
    }
    check(toHex(h.digest()) === listed.sha256, "file.hash_mismatch", "\xA76.2", "Entry SHA-256 differs from the manifest", {
      path: entry.name
    });
  }
  zipHash.update(dir.centralBytes);
  zipHash.update(dir.eocdBytes);
  const result = finishMetadata(manifest, signature, retained, png, budget, toHex(zipHash.digest()));
  check(result.zipBytes === source.size, "zip.size_formula", "\xA72.1", "ZIP size differs from the \xA72.1 formula");
  return result;
}
async function streamSource(src, chunk, sink) {
  if (src instanceof Uint8Array) {
    sink(src);
    return;
  }
  for (let off = 0; off < src.size; off += chunk) sink(await readSource(src, off, Math.min(chunk, src.size - off)));
}
async function loadSmall(src) {
  return src instanceof Uint8Array ? src : readSource(src, 0, src.size);
}
async function verifyLooseBundle(files, options = {}) {
  const budget = resolveBudget(options.budget);
  let total = 0;
  for (const v of files.values()) total += v instanceof Uint8Array ? v.length : v.size;
  if (total > budget.maxTotalBytes)
    incomplete("budget.total_bytes", "\xA76", "Bundle exceeds the local verification budget", { observed: total });
  const mSrc = files.get("manifest.json");
  const sSrc = files.get("manifest.json.sig");
  if (!mSrc) fail("bundle.missing_file", "\xA72", "manifest.json is missing", { path: "manifest.json" });
  if (!sSrc) fail("bundle.missing_file", "\xA72", "manifest.json.sig is missing", { path: "manifest.json.sig" });
  const mSize = mSrc instanceof Uint8Array ? mSrc.length : mSrc.size;
  if (mSize > budget.maxManifestBytes) incomplete("budget.manifest_bytes", "\xA76", "manifest.json exceeds the local size budget");
  const sSize = sSrc instanceof Uint8Array ? sSrc.length : sSrc.size;
  check(sSize === 64, "signature.length", "\xA73", "manifest.json.sig must be exactly 64 bytes", { observed: sSize });
  const manifestBytes = await loadSmall(mSrc);
  const signature = await loadSmall(sSrc);
  const manifest = verifyManifest(manifestBytes, signature, { expectedId: options.expectedId, budget });
  for (const path of files.keys()) {
    if (path === "manifest.json" || path === "manifest.json.sig" || path === "manifest.json.sig.tsr") continue;
    check(manifest.files.has(path), "bundle.unlisted_file", "\xA73, \xA76.4", "Bundle contains a file not listed in the manifest", { path });
  }
  const retained = /* @__PURE__ */ new Map();
  const png = /* @__PURE__ */ new Map();
  for (const [path, entry] of manifest.files) {
    const src = files.get(path);
    if (!src) fail("bundle.missing_file", "\xA73, \xA76.4", "Listed file is missing", { path });
    const size = src instanceof Uint8Array ? src.length : src.size;
    check(size === entry.bytes, "file.size_mismatch", "\xA76.2", "File size differs from the manifest", { path, observed: size });
    const keep = TEXT_FILES.has(path) || (options.retain?.(path) ?? false);
    if (TEXT_FILES.has(path)) {
      const limit = path === "sci.json" ? budget.maxMetadataBytes : budget.maxTextBytes;
      if (size > limit) incomplete("budget.text_bytes", "\xA76", `${path} exceeds the local budget`, { path });
    }
    const h = createSha256();
    const sinks = [h, ...pngSink(png, path, entry.bytes)];
    if (keep) {
      const data = await loadSmall(src);
      for (const sink of sinks) sink.update(data);
      retained.set(path, data);
    } else {
      await streamSource(src, budget.chunkBytes, (c) => {
        for (const sink of sinks) sink.update(c);
      });
    }
    check(toHex(h.digest()) === entry.sha256, "file.hash_mismatch", "\xA76.2", "File SHA-256 differs from the manifest", { path });
  }
  let zipSha256;
  if (options.computeZipSha256 ?? true) {
    zipSha256 = await canonicalZipSha256(manifestBytes, signature, manifest, files, budget.chunkBytes);
  }
  return finishMetadata(manifest, signature, retained, png, budget, zipSha256);
}
async function canonicalZipSha256(manifestBytes, signature, manifest, files, chunk) {
  const h = createSha256();
  const entries = [];
  const names = [...manifest.files.keys()].sort(compareAscii);
  const all = [
    { name: "manifest.json", src: manifestBytes },
    { name: "manifest.json.sig", src: signature },
    ...names.map((name) => ({ name, src: files.get(name) }))
  ];
  const inMemory = all.every((e) => e.src instanceof Uint8Array);
  if (inMemory) {
    for (const e of all) entries.push({ name: e.name, data: e.src });
    for (const c of canonicalZipChunks(entries)) h.update(c);
    return toHex(h.digest());
  }
  const crcs = [];
  for (const e of all) {
    const c = new Crc32();
    await streamSource(e.src, chunk, (d) => c.update(d));
    crcs.push(c.value());
  }
  const central = [];
  let offset = 0;
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    if (!e) continue;
    const size = e.src instanceof Uint8Array ? e.src.length : e.src.size;
    const [local, name] = localHeaderFor(e.name, crcs[i] ?? 0, size);
    h.update(local);
    h.update(name);
    await streamSource(e.src, chunk, (d) => h.update(d));
    central.push(centralHeaderFor(e.name, crcs[i] ?? 0, size, offset));
    offset += local.length + name.length + size;
  }
  let cdSize = 0;
  for (const c of central) {
    h.update(c);
    cdSize += c.length;
  }
  h.update(eocdFor(all.length, cdSize, offset));
  return toHex(h.digest());
}
function le(fields) {
  const len = fields.reduce((n, [, w]) => n + w, 0);
  const out = new Uint8Array(len);
  const dv = new DataView(out.buffer);
  let o = 0;
  for (const [v, w] of fields) {
    if (w === 2) dv.setUint16(o, v, true);
    else dv.setUint32(o, v >>> 0, true);
    o += w;
  }
  return out;
}
function localHeaderFor(name, crc, size) {
  const nb = new TextEncoder().encode(name);
  return [
    le([
      [67324752, 4],
      [10, 2],
      [0, 2],
      [0, 2],
      [0, 2],
      [33, 2],
      [crc, 4],
      [size, 4],
      [size, 4],
      [nb.length, 2],
      [0, 2]
    ]),
    nb
  ];
}
function centralHeaderFor(name, crc, size, offset) {
  const nb = new TextEncoder().encode(name);
  const h = le([
    [33639248, 4],
    [10, 2],
    [10, 2],
    [0, 2],
    [0, 2],
    [0, 2],
    [33, 2],
    [crc, 4],
    [size, 4],
    [size, 4],
    [nb.length, 2],
    [0, 2],
    [0, 2],
    [0, 2],
    [0, 2],
    [0, 4],
    [offset, 4]
  ]);
  const out = new Uint8Array(h.length + nb.length);
  out.set(h);
  out.set(nb, h.length);
  return out;
}
function eocdFor(n, cdSize, cdOffset) {
  return le([
    [101010256, 4],
    [0, 2],
    [0, 2],
    [n, 2],
    [n, 2],
    [cdSize, 4],
    [cdOffset, 4],
    [0, 2]
  ]);
}
function verifyManifestScope(manifestBytes, signature, options = {}) {
  const manifest = verifyManifest(manifestBytes, signature, { expectedId: options.expectedId, budget: options.budget });
  const zipBytes = zipSizeOf(manifestBytes.length, signature.length, manifest.files);
  return { manifest, zipBytes, withinBaselineZipLimit: zipBytes <= BASELINE_LIMITS.zipBytes };
}
function checkZipBundle(input, options) {
  return captureAsync(() => verifyZipBundle(input, options));
}
function checkLooseBundle(files, options) {
  return captureAsync(() => verifyLooseBundle(files, options));
}

// src/idna.ts
var BASE = 36;
var TMIN = 1;
var TMAX = 26;
var SKEW = 38;
var DAMP = 700;
var INITIAL_BIAS = 72;
var INITIAL_N = 128;
var MAXINT = 2147483647;
function adapt(delta, numPoints, firstTime) {
  let d = firstTime ? Math.floor(delta / DAMP) : delta >> 1;
  d += Math.floor(d / numPoints);
  let k = 0;
  while (d > (BASE - TMIN) * TMAX >> 1) {
    d = Math.floor(d / (BASE - TMIN));
    k += BASE;
  }
  return k + Math.floor((BASE - TMIN + 1) * d / (d + SKEW));
}
function digitValue(c) {
  if (c >= 48 && c <= 57) return c - 22;
  if (c >= 65 && c <= 90) return c - 65;
  if (c >= 97 && c <= 122) return c - 97;
  return BASE;
}
function digitChar(d) {
  return String.fromCharCode(d < 26 ? d + 97 : d + 22);
}
function punycodeDecode(input) {
  const output = [];
  const delim = input.lastIndexOf("-");
  const basic = Math.max(delim, 0);
  for (let j = 0; j < basic; j++) {
    const c = input.charCodeAt(j);
    if (c >= 128) return null;
    output.push(c);
  }
  let n = INITIAL_N;
  let bias = INITIAL_BIAS;
  let i = 0;
  for (let pos = delim < 0 ? 0 : delim + 1; pos < input.length; ) {
    const oldi = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      if (pos >= input.length) return null;
      const digit = digitValue(input.charCodeAt(pos++));
      if (digit >= BASE) return null;
      if (digit > Math.floor((MAXINT - i) / w)) return null;
      i += digit * w;
      const t = k <= bias ? TMIN : k >= bias + TMAX ? TMAX : k - bias;
      if (digit < t) break;
      if (w > Math.floor(MAXINT / (BASE - t))) return null;
      w *= BASE - t;
    }
    const len = output.length + 1;
    bias = adapt(i - oldi, len, oldi === 0);
    if (Math.floor(i / len) > MAXINT - n) return null;
    n += Math.floor(i / len);
    i %= len;
    if (n > 1114111 || n >= 55296 && n <= 57343) return null;
    output.splice(i, 0, n);
    i++;
  }
  return String.fromCodePoint(...output);
}
function punycodeEncode(input) {
  const cps = [...input].map((c) => c.codePointAt(0) ?? 0);
  let out = "";
  for (const c of cps) if (c < 128) out += String.fromCharCode(c);
  const b = out.length;
  let h = b;
  if (b > 0) out += "-";
  let n = INITIAL_N;
  let delta = 0;
  let bias = INITIAL_BIAS;
  while (h < cps.length) {
    let m = MAXINT;
    for (const c of cps) if (c >= n && c < m) m = c;
    if (m - n > Math.floor((MAXINT - delta) / (h + 1))) return null;
    delta += (m - n) * (h + 1);
    n = m;
    for (const c of cps) {
      if (c < n && ++delta > MAXINT) return null;
      if (c === n) {
        let q = delta;
        for (let k = BASE; ; k += BASE) {
          const t = k <= bias ? TMIN : k >= bias + TMAX ? TMAX : k - bias;
          if (q < t) break;
          out += digitChar(t + (q - t) % (BASE - t));
          q = Math.floor((q - t) / (BASE - t));
        }
        out += digitChar(q);
        bias = adapt(delta, h + 1, h === b);
        delta = 0;
        h++;
      }
    }
    delta++;
    n++;
  }
  return out;
}
var EXCEPTIONS = /* @__PURE__ */ new Map([
  [223, "PVALID"],
  [962, "PVALID"],
  [1789, "PVALID"],
  [1790, "PVALID"],
  [3851, "PVALID"],
  [12295, "PVALID"],
  [183, "CONTEXTO"],
  [885, "CONTEXTO"],
  [1523, "CONTEXTO"],
  [1524, "CONTEXTO"],
  [12539, "CONTEXTO"],
  [1600, "DISALLOWED"],
  [2042, "DISALLOWED"],
  [12334, "DISALLOWED"],
  [12335, "DISALLOWED"],
  [12337, "DISALLOWED"],
  [12338, "DISALLOWED"],
  [12339, "DISALLOWED"],
  [12340, "DISALLOWED"],
  [12341, "DISALLOWED"],
  [12347, "DISALLOWED"]
]);
for (let c = 1632; c <= 1641; c++) EXCEPTIONS.set(c, "CONTEXTO");
for (let c = 1776; c <= 1785; c++) EXCEPTIONS.set(c, "CONTEXTO");
var RE_UNASSIGNED = /^\p{Cn}$/u;
var RE_IGNORABLE = /^[\p{Default_Ignorable_Code_Point}\p{White_Space}\p{Noncharacter_Code_Point}]$/u;
var RE_LETTER_DIGIT = /^[\p{Ll}\p{Lu}\p{Lo}\p{Nd}\p{Lm}\p{Mn}\p{Mc}]$/u;
function derivedProperty(cp) {
  const ex = EXCEPTIONS.get(cp);
  if (ex) return ex;
  const ch = String.fromCodePoint(cp);
  if (RE_UNASSIGNED.test(ch)) return "UNASSIGNED";
  if (cp >= 97 && cp <= 122 || cp >= 48 && cp <= 57 || cp === 45) return "PVALID";
  if (cp === 8204 || cp === 8205) return "CONTEXTJ";
  if (ch.normalize("NFKC").toLowerCase().normalize("NFKC") !== ch) return "DISALLOWED";
  if (RE_IGNORABLE.test(ch)) return "DISALLOWED";
  if (cp >= 8400 && cp <= 8447 || cp >= 119040 && cp <= 119375) return "DISALLOWED";
  if (cp >= 4352 && cp <= 4607 || cp >= 43360 && cp <= 43391 || cp >= 55216 && cp <= 55295) return "DISALLOWED";
  if (RE_LETTER_DIGIT.test(ch)) return "PVALID";
  return "DISALLOWED";
}
var VIRAMA = [
  [2381, 2381],
  [2509, 2509],
  [2637, 2637],
  [2765, 2765],
  [2893, 2893],
  [3021, 3021],
  [3149, 3149],
  [3277, 3277],
  [3387, 3388],
  [3405, 3405],
  [3530, 3530],
  [3642, 3642],
  [3770, 3770],
  [3972, 3972],
  [4153, 4154],
  [5908, 5909],
  [5940, 5940],
  [6098, 6098],
  [6752, 6752],
  [6980, 6980],
  [7082, 7083],
  [7154, 7155],
  [11647, 11647],
  [43014, 43014],
  [43052, 43052],
  [43204, 43204],
  [43347, 43347],
  [43456, 43456],
  [43766, 43766],
  [44013, 44013],
  [68159, 68159],
  [69702, 69702],
  [69744, 69744],
  [69759, 69759],
  [69817, 69817],
  [69939, 69940],
  [70080, 70080],
  [70197, 70197],
  [70378, 70378],
  [70477, 70477],
  [70606, 70608],
  [70722, 70722],
  [70850, 70850],
  [71103, 71103],
  [71231, 71231],
  [71350, 71350],
  [71467, 71467],
  [71737, 71737],
  [71997, 71998],
  [72160, 72160],
  [72244, 72244],
  [72263, 72263],
  [72345, 72345],
  [72767, 72767],
  [73028, 73029],
  [73111, 73111],
  [73537, 73538],
  [90415, 90415]
];
function isVirama(cp) {
  return cp !== void 0 && VIRAMA.some(([a, b]) => cp >= a && cp <= b);
}
var RE_GREEK = /^\p{Script=Greek}$/u;
var RE_HEBREW = /^\p{Script=Hebrew}$/u;
var RE_HKH = /^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]$/u;
var RE_RTL = /^[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Mende_Kikakui}\p{Script=Imperial_Aramaic}\p{Script=Phoenician}\p{Script=Kharoshthi}\p{Script=Avestan}\p{Script=Old_South_Arabian}\p{Script=Old_North_Arabian}\p{Script=Nabataean}\p{Script=Palmyrene}\p{Script=Hatran}\p{Script=Manichaean}\p{Script=Psalter_Pahlavi}\p{Script=Inscriptional_Pahlavi}\p{Script=Inscriptional_Parthian}\p{Script=Lydian}\p{Script=Cypriot}\p{Script=Old_Hungarian}]$/u;
var RE_NSM = /^[\p{Mn}\p{Me}]$/u;
function bidiClass(cp) {
  const ch = String.fromCodePoint(cp);
  if (cp === 45) return "ES";
  if (cp >= 48 && cp <= 57) return "EN";
  if (cp >= 1776 && cp <= 1785) return "EN";
  if (cp >= 1632 && cp <= 1641 || cp >= 68912 && cp <= 68921) return "AN";
  if (RE_NSM.test(ch)) return "NSM";
  if (RE_RTL.test(ch)) return "R";
  return "L";
}
function checkULabel(u) {
  if (u.length === 0 || u !== u.normalize("NFC")) return false;
  const cps = [...u].map((c) => c.codePointAt(0) ?? 0);
  if (cps[0] === 45 || cps[cps.length - 1] === 45) return false;
  if (cps[2] === 45 && cps[3] === 45) return false;
  if (/^\p{M}$/u.test(String.fromCodePoint(cps[0] ?? 0))) return false;
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i] ?? 0;
    const prop = derivedProperty(cp);
    if (prop === "PVALID") continue;
    if (prop === "CONTEXTJ") {
      if (!isVirama(cps[i - 1])) return false;
      continue;
    }
    if (prop === "CONTEXTO") {
      if (cp === 183) {
        if (cps[i - 1] !== 108 || cps[i + 1] !== 108) return false;
      } else if (cp === 885) {
        const next = cps[i + 1];
        if (next === void 0 || !RE_GREEK.test(String.fromCodePoint(next))) return false;
      } else if (cp === 1523 || cp === 1524) {
        const prev = cps[i - 1];
        if (prev === void 0 || !RE_HEBREW.test(String.fromCodePoint(prev))) return false;
      } else if (cp === 12539) {
        if (!cps.some((c) => c !== 12539 && RE_HKH.test(String.fromCodePoint(c)))) return false;
      } else if (cp >= 1632 && cp <= 1641) {
        if (cps.some((c) => c >= 1776 && c <= 1785)) return false;
      } else if (cp >= 1776 && cp <= 1785) {
        if (cps.some((c) => c >= 1632 && c <= 1641)) return false;
      } else {
        return false;
      }
      continue;
    }
    return false;
  }
  return true;
}
function checkBidiLabel(u) {
  const classes = [...u].map((c) => bidiClass(c.codePointAt(0) ?? 0));
  const first = classes[0];
  if (first !== "L" && first !== "R") return false;
  let end = classes.length - 1;
  while (end > 0 && classes[end] === "NSM") end--;
  const last = classes[end];
  if (first === "R") {
    if (classes.includes("L")) return false;
    if (last !== "R" && last !== "EN" && last !== "AN") return false;
    if (classes.includes("EN") && classes.includes("AN")) return false;
  } else {
    if (classes.includes("R") || classes.includes("AN")) return false;
    if (last !== "L" && last !== "EN") return false;
  }
  return true;
}
function decodeALabel(label) {
  if (!label.startsWith("xn--") || label.length > 63 || !/^[a-z0-9-]+$/.test(label)) return null;
  const u = punycodeDecode(label.slice(4));
  if (u === null || [...u].every((c) => (c.codePointAt(0) ?? 0) < 128)) return null;
  if (!checkULabel(u)) return null;
  if (punycodeEncode(u) !== label.slice(4)) return null;
  return u;
}
function isValidClaimDomain(domain) {
  if (domain.length === 0 || domain.length > 253 || domain.endsWith(".")) return false;
  if (!/^[a-z0-9.-]+$/.test(domain)) return false;
  const labels = domain.split(".");
  const uLabels = [];
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) return false;
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) return false;
    if (label[2] === "-" && label[3] === "-") {
      const u = decodeALabel(label);
      if (u === null) return false;
      uLabels.push(u);
    } else {
      uLabels.push(label);
    }
  }
  if (/^[0-9]+$/.test(labels[labels.length - 1] ?? "")) return false;
  const isBidiDomain = uLabels.some(
    (u) => [...u].some((c) => {
      const k = bidiClass(c.codePointAt(0) ?? 0);
      return k === "R" || k === "AN";
    })
  );
  if (isBidiDomain && !uLabels.every(checkBidiLabel)) return false;
  return true;
}

// src/time.ts
var RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/;
function daysInMonth(y, m) {
  if (m === 2) return y % 4 === 0 && y % 100 !== 0 || y % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}
function parseRfc3339(text) {
  const m = RFC3339.exec(text);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6]].map((x) => Number(x));
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo) || h > 23 || mi > 59 || s > 60) return null;
  let offset = 0;
  if (m[9] !== void 0) {
    const oh = Number(m[10]);
    const om = Number(m[11]);
    if (oh > 23 || om > 59) return null;
    offset = (oh * 60 + om) * 60 * (m[9] === "-" ? -1 : 1);
  }
  const frac = m[7] ?? "";
  let nanos = Number(`${frac}000000000`.slice(0, 9));
  if (frac.length > 9 && /[1-9]/.test(frac.slice(9))) nanos += 1;
  let sec = s;
  if (s === 60) {
    sec = 59;
    nanos = 999999999;
  }
  const date = /* @__PURE__ */ new Date(0);
  date.setUTCFullYear(y, mo - 1, d);
  date.setUTCHours(h, mi, sec, 0);
  const base = date.getTime() / 1e3;
  if (!Number.isFinite(base)) return null;
  let seconds = base - offset;
  if (nanos > 999999999) {
    seconds += 1;
    nanos -= 1e9;
  }
  return { seconds, nanos };
}
function instantFromDate(date) {
  const ms = date.getTime();
  const seconds = Math.floor(ms / 1e3);
  return { seconds, nanos: (ms - seconds * 1e3) * 1e6 };
}
function compareInstants(a, b) {
  if (a.seconds !== b.seconds) return a.seconds < b.seconds ? -1 : 1;
  return a.nanos === b.nanos ? 0 : a.nanos < b.nanos ? -1 : 1;
}
function formatUtc(date) {
  const iso = date.toISOString();
  return iso.endsWith(".000Z") ? `${iso.slice(0, -5)}Z` : iso;
}

// src/claims.ts
function parseAccount(value, path = "/account", requirement = "\xA75.2.1") {
  if (!isObject(value)) fail("claim.account_type", requirement, "account must be an object", { path });
  checkFields(value, ["type", "id"], [], requirement, path);
  const type = value.get("type");
  const id = value.get("id");
  check(
    typeof type === "string" && typeof id === "string",
    "claim.account_strings",
    requirement,
    "account.type and account.id must be strings",
    { path }
  );
  return { type, id };
}
function checkAccountMethod(account) {
  switch (account.type) {
    case "domain":
      check(
        isValidClaimDomain(account.id),
        "claim.domain",
        "\xA75.2.2",
        "account.id must be a lowercase ASCII DNS host name with valid IDNA2008 A-labels, no final dot, and not an IP address",
        {
          observed: account.id
        }
      );
      return "domain";
    case "github":
      check(/^[a-z0-9](?:[a-z0-9-]{0,38})$/.test(account.id), "claim.github", "\xA75.2.3", "account.id must be a lowercase GitHub login", {
        observed: account.id
      });
      return "github";
    case "huggingface":
      check(
        /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,94}[A-Za-z0-9])?$/.test(account.id) && !account.id.includes(".."),
        "claim.huggingface",
        "\xA75.2.4",
        "account.id must be a Hugging Face user or organization name",
        {
          observed: account.id
        }
      );
      return "huggingface";
    default:
      return fail("claim.unknown_method", "\xA75.2", "Unknown account method", { observed: account.type });
  }
}
function claimLocations(account, x) {
  const method = checkAccountMethod(account);
  const make = (base) => ({ json: `${base}${x}.json`, sig: `${base}${x}.json.sig` });
  switch (method) {
    case "domain":
      return [make(`https://${account.id}/.well-known/sci/keys/`)];
    case "github":
      return [
        make(`https://raw.githubusercontent.com/${account.id}/${account.id}/main/sci/keys/`),
        make(`https://raw.githubusercontent.com/${account.id}/.github/main/sci/keys/`)
      ];
    case "huggingface":
      return [make(`https://huggingface.co/spaces/${account.id}/README/resolve/main/sci/keys/`)];
  }
}
function parseClaim(bytes, signature, budget) {
  const b = resolveBudget(budget);
  if (bytes.length > b.maxJsonBytes) incomplete("budget.json_bytes", "\xA76", "Claim exceeds the local size budget");
  const value = parseJsonBytes(bytes, { maxDepth: b.maxJsonDepth, path: "claim" });
  const obj = checkRecordSchema(value, SCHEMAS.claim, "\xA75.2.1", "claim");
  checkFields(obj, ["schema", "public_key", "account", "expires"], ["note", "name"], "\xA75.2.1");
  const { jwk, bytes: keyBytes } = parsePublicJwk(obj.get("public_key"), "/public_key");
  const account = parseAccount(obj.get("account"));
  let note;
  if (obj.has("note")) {
    const n = obj.get("note");
    if (typeof n !== "string") fail("claim.note", "\xA75.2.1", "note must be a string", { path: "/note" });
    checkText(n, { controls: true, nonblank: true, maxCodePoints: 2500, path: "/note", requirement: "\xA75.2.1, \xA74.2" });
    note = n;
  }
  let name;
  if (obj.has("name")) {
    const n = obj.get("name");
    if (typeof n !== "string") fail("claim.name", "\xA75.2.1", "name must be a string", { path: "/name" });
    checkText(n, { nonblank: true, maxCodePoints: 80, path: "/name", requirement: "\xA75.2.1" });
    name = n;
  }
  const expires = obj.get("expires");
  if (typeof expires !== "string") fail("claim.expires", "\xA75.2.1", "expires must be a string", { path: "/expires" });
  const expiresAt = parseRfc3339(expires);
  if (!expiresAt) fail("claim.expires", "\xA75.2.1", "expires must be an RFC 3339 date-time", { path: "/expires", observed: expires });
  verifyEd25519(keyBytes, bytes, signature, "claim.json.sig");
  return {
    publicKey: jwk,
    publicKeyBytes: keyBytes,
    account,
    ...note !== void 0 ? { note } : {},
    ...name !== void 0 ? { name } : {},
    expires,
    expiresAt,
    bytes
  };
}
function verifyClaim(bytes, signature, options) {
  const claim = parseClaim(bytes, signature, options.budget);
  check(claim.publicKey.x === options.expectedPublicKeyX, "claim.key_mismatch", "\xA76.6", "Claim key differs from the expected key", {
    observed: claim.publicKey.x
  });
  check(
    claim.account.type === options.requestedAccount.type && claim.account.id === options.requestedAccount.id,
    "claim.account_mismatch",
    "\xA76.6",
    "Claim account differs from the requested account",
    { observed: `${claim.account.type}:${claim.account.id}` }
  );
  checkAccountMethod(claim.account);
  check(compareInstants(instantFromDate(options.now), claim.expiresAt) < 0, "claim.expired", "\xA76.6", "Current time is not before expires", {
    observed: claim.expires
  });
  check(!options.knownRevocation, "claim.key_revoked", "\xA75.3, \xA76.6", "The key has a known verified revocation");
  check(options.retrievedFromAccountLocation, "claim.not_hosted", "\xA75.2, \xA76.6", "Claim was not retrieved from the account location");
  return claim;
}
function verifyRevocation(bytes, signature, options = {}) {
  const b = resolveBudget(options.budget);
  if (bytes.length > b.maxJsonBytes) incomplete("budget.json_bytes", "\xA76", "Revocation exceeds the local size budget");
  const value = parseJsonBytes(bytes, { maxDepth: b.maxJsonDepth, path: "revocation.json" });
  const obj = checkRecordSchema(value, SCHEMAS.revocation, "\xA75.3", "revocation.json");
  checkFields(obj, ["schema", "public_key"], [], "\xA75.3");
  const { jwk, bytes: keyBytes } = parsePublicJwk(obj.get("public_key"), "/public_key");
  verifyEd25519(keyBytes, bytes, signature, "revocation.json.sig");
  if (options.expectedPublicKeyX !== void 0) {
    check(jwk.x === options.expectedPublicKeyX, "revocation.key_mismatch", "\xA78.1.2", "Revocation names a different key", {
      observed: jwk.x
    });
  }
  return { publicKey: jwk, publicKeyBytes: keyBytes, bytes };
}

// src/template.ts
var LITERAL_CHAR = /^[^\x00-\x20\x7f"'%<>\\^`{|}]$/u;
function parseTemplate(template, requirement = "\xA78", path) {
  const parts = [];
  let literal = "";
  for (let i = 0; i < template.length; ) {
    const ch = template[i] ?? "";
    if (ch === "{") {
      const close = template.indexOf("}", i + 1);
      const open = template.indexOf("{", i + 1);
      if (close < 0 || open >= 0 && open < close)
        fail("template.unclosed", requirement, "Unclosed template expression", { path, observed: template });
      const expr = template.slice(i + 1, close);
      const m = /^(\+?)([A-Za-z0-9_]+)$/.exec(expr);
      if (!m) fail("template.expression", requirement, "Only {var} and {+var} expressions are permitted", { path, observed: `{${expr}}` });
      if (literal) parts.push({ literal });
      literal = "";
      parts.push({ expression: expr, name: m[2] ?? "", reserved: m[1] === "+" });
      i = close + 1;
      continue;
    }
    if (ch === "}") fail("template.unbalanced", requirement, 'Unbalanced "}" in template', { path, observed: template });
    if (ch === "%") {
      if (!/^%[0-9A-Fa-f]{2}$/.test(template.slice(i, i + 3)))
        fail("template.literal", requirement, "Invalid percent-encoding in template literal", { path });
      literal += template.slice(i, i + 3);
      i += 3;
      continue;
    }
    const cp = template.codePointAt(i) ?? 0;
    const c = String.fromCodePoint(cp);
    if (!LITERAL_CHAR.test(c)) fail("template.literal", requirement, "Character not permitted in template literal", { path, observed: c });
    literal += c;
    i += c.length;
  }
  if (literal) parts.push({ literal });
  return parts;
}
var UNRESERVED2 = /[A-Za-z0-9\-._~]/;
var RESERVED = /[:/?#[\]@!$&'()*+,;=]/;
function encodeValue(value, reserved) {
  let out = "";
  const bytes = new TextEncoder().encode(value);
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] ?? 0;
    const c = String.fromCharCode(b);
    if (b < 128 && UNRESERVED2.test(c)) out += c;
    else if (reserved && b < 128 && RESERVED.test(c)) out += c;
    else if (reserved && c === "%" && /^[0-9A-Fa-f]{2}$/.test(String.fromCharCode(bytes[i + 1] ?? 0, bytes[i + 2] ?? 0))) out += c;
    else out += `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}
function encodeLiteral(lit) {
  let out = "";
  for (const ch of lit) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 128) out += ch;
    else for (const b of new TextEncoder().encode(ch)) out += `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}
function expandParts(parts, vars) {
  let out = "";
  for (const p of parts) {
    if ("literal" in p) out += encodeLiteral(p.literal);
    else {
      const v = vars[p.name];
      if (v === void 0) throw new RangeError(`missing template variable ${p.name}`);
      out += encodeValue(v, p.reserved);
    }
  }
  return out;
}
function expandTemplate(template, vars, allowed) {
  const parts = parseTemplate(template);
  if (allowed) {
    for (const p of parts) {
      if ("expression" in p && !allowed.includes(p.expression))
        fail("template.expression", "\xA78", "Expression not permitted for this field", { observed: `{${p.expression}}` });
    }
  }
  return expandParts(parts, vars);
}
function checkUrlTemplate(template, allowed, required, requirement, path) {
  const parts = parseTemplate(template, requirement, path);
  const seen = /* @__PURE__ */ new Set();
  for (const p of parts) {
    if ("expression" in p) {
      if (!allowed.includes(p.expression))
        fail("template.expression", requirement, "Template expression not permitted for this field", {
          path,
          observed: `{${p.expression}}`
        });
      seen.add(p.expression);
    }
  }
  for (const r of required) if (!seen.has(r)) fail("template.missing_expression", requirement, `Template must contain {${r}}`, { path });
  const sample = {
    id: "a".repeat(64),
    id2: "aa",
    path: "files/a",
    sha256: "a".repeat(64),
    x: "a".repeat(43),
    file: "revocation.json"
  };
  const expanded = expandParts(parts, sample);
  if (!isAbsoluteHttpUrl(expanded))
    fail("descriptor.url", requirement, "URL must be an absolute HTTP(S) URL", { path, observed: template });
  return parts;
}

// src/descriptors.ts
var INDEX_FIELDS = {
  publication_lookup_url: { allowed: ["id"], required: ["id"], mandatory: true },
  revocation_lookup_url: { allowed: ["x", "file"], required: ["x", "file"], mandatory: true },
  timestamp_lookup_url: { allowed: ["id"], required: ["id"], mandatory: true },
  submit_url: { allowed: [], required: [], mandatory: false },
  policy_url: { allowed: [], required: [], mandatory: false },
  docs_url: { allowed: [], required: [], mandatory: false }
};
var ARCHIVE_FIELDS = {
  bundle_url: { allowed: ["id", "id2"] },
  entry_url: { allowed: ["id", "id2", "+path"] },
  blob_url: { allowed: ["sha256"] },
  list_url: { allowed: [] }
};
function parseDoc(bytes, path, budget) {
  const b = resolveBudget(budget);
  if (bytes.length > b.maxJsonBytes) incomplete("budget.json_bytes", "\xA76", "Document exceeds the local size budget", { path });
  return parseJsonBytes(bytes, { maxDepth: b.maxJsonDepth, path });
}
function validateIndexDescriptor(value) {
  const obj = checkRecordSchema(value, SCHEMAS.index, "\xA78.1", "index.json");
  const out = {};
  for (const [name, rule] of Object.entries(INDEX_FIELDS)) {
    if (!obj.has(name)) {
      check(!rule.mandatory, "descriptor.missing_field", "\xA78.1", `Missing required field ${name}`, { path: `/${name}` });
      continue;
    }
    const v = obj.get(name);
    if (typeof v !== "string") fail("descriptor.type", "\xA78.1", `${name} must be a string`, { path: `/${name}` });
    checkUrlTemplate(v, rule.allowed, rule.required, "\xA78.1", `/${name}`);
    out[name] = v;
  }
  return { ...out, schema: SCHEMAS.index, fields: obj };
}
function validateArchiveDescriptor(value) {
  const obj = checkRecordSchema(value, SCHEMAS.archive, "\xA78.2", "archive.json");
  const out = {};
  for (const [name, rule] of Object.entries(ARCHIVE_FIELDS)) {
    if (!obj.has(name)) continue;
    const v = obj.get(name);
    if (typeof v !== "string") fail("descriptor.type", "\xA78.2", `${name} must be a string`, { path: `/${name}` });
    checkUrlTemplate(v, rule.allowed, [], "\xA78.2", `/${name}`);
    out[name] = v;
  }
  check(
    out.bundle_url !== void 0 || out.entry_url !== void 0,
    "descriptor.no_manifest_route",
    "\xA78.2",
    "Archive descriptor must provide bundle_url or entry_url"
  );
  return { ...out, schema: SCHEMAS.archive, fields: obj };
}
function parseIndexDescriptor(bytes, budget) {
  return validateIndexDescriptor(parseDoc(bytes, "index.json", budget));
}
function parseArchiveDescriptor(bytes, budget) {
  return validateArchiveDescriptor(parseDoc(bytes, "archive.json", budget));
}
function expandField(template, allowed, vars) {
  const parts = checkUrlTemplate(template, allowed, [], "\xA78", "");
  return expandParts(parts, vars);
}
var routes = {
  publicationLookup(d, digest2) {
    return expandField(d.publication_lookup_url, ["id"], { id: digest2 });
  },
  revocationLookup(d, x, file) {
    return expandField(d.revocation_lookup_url, ["x", "file"], { x, file });
  },
  timestampLookup(d, digest2) {
    return expandField(d.timestamp_lookup_url, ["id"], { id: digest2 });
  },
  bundle(d, digest2) {
    return d.bundle_url === void 0 ? void 0 : expandField(d.bundle_url, ["id", "id2"], { id: digest2, id2: digest2.slice(0, 2) });
  },
  entry(d, digest2, path) {
    return d.entry_url === void 0 ? void 0 : expandField(d.entry_url, ["id", "id2", "+path"], { id: digest2, id2: digest2.slice(0, 2), path });
  },
  blob(d, sha2563) {
    return d.blob_url === void 0 ? void 0 : expandField(d.blob_url, ["sha256"], { sha256: sha2563 });
  }
};
var descriptorLocations = {
  index(domain) {
    return `https://${domain}/.well-known/sci/index.json`;
  },
  domain(domain) {
    return `https://${domain}/.well-known/sci/archive.json`;
  },
  github(owner, repo) {
    return `https://raw.githubusercontent.com/${owner}/${repo}/main/sci/archive.json`;
  },
  huggingface(repositoryUrl) {
    return `${repositoryUrl.replace(/\/+$/, "")}/resolve/main/sci/archive.json`;
  }
};
function descriptorUrlList(value, path, requirement, nonempty) {
  if (!isArray(value)) fail("submission.descriptors", requirement, "descriptors must be an array", { path });
  check(!nonempty || value.length > 0, "submission.descriptors_empty", requirement, "descriptors must be nonempty", { path });
  const seen = /* @__PURE__ */ new Set();
  return value.map((u, i) => {
    check(
      typeof u === "string" && isAbsoluteHttpUrl(u),
      "submission.descriptor_url",
      requirement,
      "Descriptor must be an absolute HTTP(S) URL",
      {
        path: `${path}/${i}`,
        observed: u
      }
    );
    check(!seen.has(u), "submission.descriptor_duplicate", requirement, "Descriptor URLs must be distinct", { path: `${path}/${i}` });
    seen.add(u);
    return u;
  });
}
function validateSubmissionRequest(value) {
  if (!isObject(value)) fail("submission.not_object", "\xA78.1.4", "Request must be a JSON object");
  checkFields(value, ["id", "descriptors"], ["account"], "\xA78.1.4");
  const id = value.get("id");
  check(isDigest(id), "submission.id", "\xA78.1.4", "id must be 64 lowercase hexadecimal characters", { path: "/id", observed: id });
  const descriptors = descriptorUrlList(value.get("descriptors"), "/descriptors", "\xA78.1.4", true);
  if (value.has("account")) return { id, descriptors, account: parseAccount(value.get("account"), "/account", "\xA78.1.4, \xA75.2.1") };
  return { id, descriptors };
}
function parseSubmissionRequest(bytes, budget) {
  return validateSubmissionRequest(parseDoc(bytes, "request", budget));
}
function isJsonContentType(contentType) {
  return typeof contentType === "string" && contentType.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}
function validateSubmissionResponse(status, contentType, body, requestedId, budget) {
  check(isJsonContentType(contentType), "submission.content_type", "\xA78.1.4", "Response must use application/json", {
    observed: contentType ?? null
  });
  const value = parseDoc(body, "response", budget);
  if (!isObject(value)) fail("submission.not_object", "\xA78.1.4", "Response must be a JSON object");
  if (status === 200 || status === 201) {
    check(value.get("id") === requestedId, "submission.response_id", "\xA78.1.4", "Response id must equal the requested digest", {
      observed: value.get("id") ?? null
    });
    return { kind: "success", status, id: requestedId, fields: value };
  }
  check(status >= 400 && status <= 599, "submission.status", "\xA78.1.4", "Response status must be 200, 201, 4xx, or 5xx", {
    observed: status
  });
  const error = value.get("error");
  check(isObject(error), "submission.error", "\xA78.1.4", "Error response must contain an error object");
  const code = error.get("code");
  const message = error.get("message");
  const retryable = error.get("retryable");
  check(
    typeof code === "string" && typeof message === "string" && typeof retryable === "boolean",
    "submission.error",
    "\xA78.1.4",
    "error must contain string code, string message, and Boolean retryable"
  );
  return { kind: "error", status, code, message, retryable, fields: value };
}
function interpretPublicationLookup(status, body, budget) {
  if (status === 404) return { sources: [] };
  if (status !== 200) incomplete("lookup.status", "\xA78.1.1", "Publication lookup did not succeed", { observed: status });
  const value = parseDoc(body, "lookup", budget);
  if (!isObject(value)) fail("lookup.not_object", "\xA78.1.1", "Lookup response must be a JSON object");
  check(value.has("descriptors"), "lookup.descriptors", "\xA78.1.1", "Lookup response must contain descriptors");
  return { sources: descriptorUrlList(value.get("descriptors"), "/descriptors", "\xA78.1.1", false) };
}

// src/der.ts
var REQ3 = "X.690 DER";
function frameDer(data, offset) {
  let pos = offset;
  if (pos >= data.length) return null;
  const id = data[pos++] ?? 0;
  if ((id & 31) === 31) {
    let first = true;
    let count = 0;
    for (; ; ) {
      if (pos >= data.length) return null;
      const v = data[pos++] ?? 0;
      if (first && (v & 127) === 0) return null;
      first = false;
      if (++count > 4) return null;
      if (!(v & 128)) break;
    }
  }
  if (pos >= data.length) return null;
  const l0 = data[pos++] ?? 0;
  let length;
  if (l0 < 128) length = l0;
  else {
    const n = l0 & 127;
    if (n === 0 || n > 8 || pos + n > data.length || data[pos] === 0) return null;
    length = 0;
    for (let i = 0; i < n; i++) {
      length = length * 256 + (data[pos + i] ?? 0);
      if (length > data.length) return null;
    }
    pos += n;
    if (length < 128) return null;
  }
  if (length > data.length - pos) return null;
  return pos + length;
}
function readTlv(data, offset, limit = data.length) {
  const end = frameDer(data.subarray(0, limit), offset);
  if (end === null) fail("der.malformed", REQ3, "Malformed or incomplete DER value", { path: `@${offset}` });
  let pos = offset;
  const id = data[pos++] ?? 0;
  let tag = id & 31;
  if (tag === 31) {
    tag = 0;
    for (; ; ) {
      const v = data[pos++] ?? 0;
      tag = tag * 128 + (v & 127);
      if (!(v & 128)) break;
    }
    if (tag < 31) fail("der.tag", REQ3, "High tag number form used for a low tag", { path: `@${offset}` });
  }
  const l0 = data[pos++] ?? 0;
  if (l0 >= 128) pos += l0 & 127;
  return {
    cls: id >> 6,
    constructed: (id & 32) !== 0,
    tag,
    start: offset,
    end,
    bytes: data.subarray(offset, end),
    content: data.subarray(pos, end)
  };
}
function parseDer(data) {
  const t = readTlv(data, 0);
  if (t.end !== data.length) fail("der.trailing", REQ3, "Trailing bytes after DER value");
  return t;
}
function children(t) {
  if (!t.constructed) fail("der.primitive", REQ3, "Expected a constructed value");
  const out = [];
  let pos = 0;
  while (pos < t.content.length) {
    const c = readTlv(t.content, pos);
    out.push(c);
    pos = c.end;
  }
  return out;
}
var UNIVERSAL = {
  BOOLEAN: 1,
  INTEGER: 2,
  BIT_STRING: 3,
  OCTET_STRING: 4,
  NULL: 5,
  OID: 6,
  UTF8String: 12,
  SEQUENCE: 16,
  SET: 17,
  PrintableString: 19,
  TeletexString: 20,
  IA5String: 22,
  UTCTime: 23,
  GeneralizedTime: 24,
  UniversalString: 28,
  BMPString: 30
};
function isUniversal(t, tag) {
  return t !== void 0 && t.cls === 0 && t.tag === tag;
}
function isContext(t, tag) {
  return t !== void 0 && t.cls === 2 && t.tag === tag;
}
function expectUniversal(t, tag, what) {
  if (!isUniversal(t, tag)) fail("der.unexpected", REQ3, `Expected ${what}`);
  const constructed = tag === UNIVERSAL.SEQUENCE || tag === UNIVERSAL.SET;
  if (t.constructed !== constructed) fail("der.unexpected", REQ3, `Wrong primitive/constructed form for ${what}`);
  return t;
}
function sequence(t, what) {
  return children(expectUniversal(t, UNIVERSAL.SEQUENCE, what));
}
function setOf(t, what) {
  return children(expectUniversal(t, UNIVERSAL.SET, what));
}
function integerBytes(t, what = "INTEGER") {
  const v = expectUniversal(t, UNIVERSAL.INTEGER, what).content;
  checkIntegerContent(v);
  return v;
}
function checkIntegerContent(v) {
  if (v.length === 0) fail("der.integer", REQ3, "Empty INTEGER");
  if (v.length > 1 && (v[0] === 0 && ((v[1] ?? 0) & 128) === 0 || v[0] === 255 && ((v[1] ?? 0) & 128) !== 0)) {
    fail("der.integer", REQ3, "Non-minimal INTEGER encoding");
  }
}
function smallInt(t, what = "INTEGER", implicit = false) {
  if (!t) fail("der.unexpected", REQ3, `Expected ${what}`);
  const v = implicit ? t.content : integerBytes(t, what);
  if (implicit) checkIntegerContent(v);
  if (((v[0] ?? 0) & 128) !== 0 || v.length > 6) fail("der.integer", REQ3, `${what} out of range`);
  let n = 0;
  for (const b of v) n = n * 256 + b;
  return n;
}
function oid(t, what = "OBJECT IDENTIFIER") {
  const v = expectUniversal(t, UNIVERSAL.OID, what).content;
  if (v.length === 0 || ((v[v.length - 1] ?? 0) & 128) !== 0) fail("der.oid", REQ3, "Malformed OID");
  const arcs = [];
  let acc = 0;
  let started = false;
  for (const b of v) {
    if (!started && b === 128) fail("der.oid", REQ3, "Non-minimal OID arc");
    started = true;
    acc = acc * 128 + (b & 127);
    if (acc > Number.MAX_SAFE_INTEGER / 128) fail("der.oid", REQ3, "OID arc too large");
    if (!(b & 128)) {
      arcs.push(acc);
      acc = 0;
      started = false;
    }
  }
  const first = arcs[0] ?? 0;
  const head = first < 40 ? [0, first] : first < 80 ? [1, first - 40] : [2, first - 80];
  return [...head, ...arcs.slice(1)].join(".");
}
function octetString(t, what = "OCTET STRING") {
  return expectUniversal(t, UNIVERSAL.OCTET_STRING, what).content;
}
function bitStringBytes(t, what = "BIT STRING") {
  const v = expectUniversal(t, UNIVERSAL.BIT_STRING, what).content;
  if (v.length === 0 || v[0] !== 0) fail("der.bit_string", REQ3, `${what} must have zero unused bits`);
  return v.subarray(1);
}
function bitStringBits(t) {
  const v = expectUniversal(t, UNIVERSAL.BIT_STRING, "BIT STRING").content;
  if (v.length === 0 || (v[0] ?? 0) > 7) fail("der.bit_string", REQ3, "Malformed BIT STRING");
  const out = /* @__PURE__ */ new Set();
  for (let i = 1; i < v.length; i++) for (let b = 0; b < 8; b++) if ((v[i] ?? 0) >> 7 - b & 1) out.add((i - 1) * 8 + b);
  return out;
}
function boolean(t) {
  const v = expectUniversal(t, UNIVERSAL.BOOLEAN, "BOOLEAN").content;
  if (v.length !== 1 || v[0] !== 0 && v[0] !== 255) fail("der.boolean", REQ3, "Non-DER BOOLEAN");
  return v[0] === 255;
}
function ascii(v) {
  let s = "";
  for (const b of v) s += String.fromCharCode(b);
  return s;
}
function time(t, what = "Time") {
  if (t?.cls !== 0 || t.constructed) fail("der.time", REQ3, `Expected ${what}`);
  const s = ascii(t.content);
  let year;
  let rest;
  if (t.tag === UNIVERSAL.UTCTime) {
    const m = /^(\d{2})(\d{10})Z$/.exec(s);
    if (!m) fail("der.time", REQ3, "Non-DER UTCTime");
    const yy = Number(m[1]);
    year = yy < 50 ? 2e3 + yy : 1900 + yy;
    rest = m[2] ?? "";
  } else if (t.tag === UNIVERSAL.GeneralizedTime) {
    const m = /^(\d{4})(\d{10})(?:\.(\d*[1-9]))?Z$/.exec(s);
    if (!m) fail("der.time", REQ3, "Non-DER GeneralizedTime");
    year = Number(m[1]);
    rest = (m[2] ?? "") + (m[3] !== void 0 ? `.${m[3]}` : "");
  } else {
    return fail("der.time", REQ3, `Expected ${what}`);
  }
  const mo = rest.slice(0, 2);
  const d = rest.slice(2, 4);
  const h = rest.slice(4, 6);
  const mi = rest.slice(6, 8);
  const sec = rest.slice(8, 10);
  const frac = rest.slice(10);
  const text = `${String(year).padStart(4, "0")}-${mo}-${d}T${h}:${mi}:${sec}${frac}Z`;
  const instant = parseRfc3339Strict(text);
  return { instant, text };
}
function parseRfc3339Strict(text) {
  const i = parseRfc3339(text);
  if (!i) fail("der.time", REQ3, "Invalid date/time value");
  return i;
}
function instantLE(a, b) {
  return compareInstants(a, b) <= 0;
}
function instantLT(a, b) {
  return compareInstants(a, b) < 0;
}
function algorithmId(t, what = "AlgorithmIdentifier") {
  const parts = sequence(t, what);
  if (parts.length < 1 || parts.length > 2) fail("der.algorithm", REQ3, `Malformed ${what}`);
  const id = oid(parts[0]);
  return parts[1] ? { oid: id, params: parts[1] } : { oid: id };
}
function directoryString(t) {
  const v = t.content;
  switch (t.tag) {
    case UNIVERSAL.UTF8String:
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(v);
      } catch {
        return "\uFFFD";
      }
    case UNIVERSAL.PrintableString:
    case UNIVERSAL.IA5String:
    case UNIVERSAL.TeletexString:
      return ascii(v);
    case UNIVERSAL.BMPString: {
      let s = "";
      for (let i = 0; i + 1 < v.length; i += 2) s += String.fromCharCode((v[i] ?? 0) << 8 | (v[i + 1] ?? 0));
      return s;
    }
    case UNIVERSAL.UniversalString: {
      let s = "";
      for (let i = 0; i + 3 < v.length; i += 4) {
        const cp = ((v[i] ?? 0) << 24 | (v[i + 1] ?? 0) << 16 | (v[i + 2] ?? 0) << 8 | (v[i + 3] ?? 0)) >>> 0;
        s += cp <= 1114111 ? String.fromCodePoint(cp) : "\uFFFD";
      }
      return s;
    }
    default:
      return `#${Array.from(t.bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
}
var NAME_KEYS = {
  "2.5.4.3": "CN",
  "2.5.4.6": "C",
  "2.5.4.7": "L",
  "2.5.4.8": "ST",
  "2.5.4.10": "O",
  "2.5.4.11": "OU",
  "2.5.4.5": "serialNumber",
  "1.2.840.113549.1.9.1": "emailAddress",
  "0.9.2342.19200300.100.1.25": "DC"
};
function renderName(nameDer) {
  try {
    const rdns = sequence(parseDer(nameDer), "Name");
    const parts = [];
    for (const rdn of rdns) {
      const atvs = setOf(rdn, "RDN").map((atv) => {
        const [type, value] = sequence(atv, "AttributeTypeAndValue");
        const key = NAME_KEYS[oid(type)] ?? oid(type);
        const text = value ? directoryString(value) : "";
        return `${key}=${text.replace(/([,+"\\<>;])/g, "\\$1")}`;
      });
      parts.push(atvs.join("+"));
    }
    return parts.reverse().join(",");
  } catch {
    return "(unparseable name)";
  }
}

// node_modules/@noble/hashes/hmac.js
var _HMAC = class {
  oHash;
  iHash;
  blockLen;
  outputLen;
  canXOF = false;
  finished = false;
  destroyed = false;
  constructor(hash, key) {
    ahash(hash);
    abytes(key, void 0, "key");
    this.iHash = hash.create();
    if (typeof this.iHash.update !== "function")
      throw new Error("expected Hash instance");
    this.blockLen = this.iHash.blockLen;
    this.outputLen = this.iHash.outputLen;
    const blockLen = this.blockLen;
    const pad = new Uint8Array(blockLen);
    pad.set(key.length > blockLen ? hash.create().update(key).digest() : key);
    for (let i = 0; i < pad.length; i++)
      pad[i] ^= 54;
    this.iHash.update(pad);
    this.oHash = hash.create();
    for (let i = 0; i < pad.length; i++)
      pad[i] ^= 54 ^ 92;
    this.oHash.update(pad);
    clean(pad);
  }
  update(buf2) {
    aexists(this);
    this.iHash.update(buf2);
    return this;
  }
  digestInto(out) {
    aexists(this);
    aoutput(out, this);
    this.finished = true;
    const buf2 = out.subarray(0, this.outputLen);
    this.iHash.digestInto(buf2);
    this.oHash.update(buf2);
    this.oHash.digestInto(buf2);
    this.destroy();
  }
  digest() {
    const out = new Uint8Array(this.oHash.outputLen);
    this.digestInto(out);
    return out;
  }
  _cloneInto(to) {
    to ||= Object.create(Object.getPrototypeOf(this), {});
    const { oHash, iHash, finished, destroyed, blockLen, outputLen, canXOF } = this;
    to = to;
    to.finished = finished;
    to.destroyed = destroyed;
    to.blockLen = blockLen;
    to.outputLen = outputLen;
    to.canXOF = canXOF;
    to.oHash = oHash._cloneInto(to.oHash);
    to.iHash = iHash._cloneInto(to.iHash);
    return to;
  }
  clone() {
    return this._cloneInto();
  }
  destroy() {
    this.destroyed = true;
    this.oHash.destroy();
    this.iHash.destroy();
  }
};
var hmac = /* @__PURE__ */ (() => {
  const hmac_ = ((hash, key, message) => new _HMAC(hash, key).update(message).digest());
  hmac_.create = (hash, key) => new _HMAC(hash, key);
  return hmac_;
})();

// node_modules/@noble/curves/abstract/der.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var _0n5 = /* @__PURE__ */ BigInt(0);
var DERErr = class extends Error {
  constructor(m = "") {
    super(m);
  }
};
var _DER = {
  // asn.1 DER encoding utils
  Err: DERErr,
  // Basic building block is TLV (Tag-Length-Value)
  _tlv: {
    encode: (tag, data) => {
      const { Err: E } = _DER;
      asafenumber(tag, "tag");
      if (tag < 0 || tag > 255)
        throw new E("tlv.encode: wrong tag");
      astring(data, "data");
      if (data.length & 1)
        throw new E("tlv.encode: unpadded data");
      const dataLen = data.length / 2;
      const len = numberToHexUnpadded(dataLen);
      if (len.length / 2 & 128)
        throw new E("tlv.encode: long form length too big");
      const lenLen = dataLen > 127 ? numberToHexUnpadded(len.length / 2 | 128) : "";
      const t = numberToHexUnpadded(tag);
      return t + lenLen + len + data;
    },
    // v - value, l - left bytes (unparsed)
    decode(tag, data) {
      const { Err: E } = _DER;
      data = abytes2(data, void 0, "DER data");
      let pos = 0;
      if (tag < 0 || tag > 255)
        throw new E("tlv.decode: wrong tag");
      if (data.length < 2 || data[pos++] !== tag)
        throw new E("tlv.decode: wrong tlv");
      const first = data[pos++];
      const isLong = !!(first & 128);
      let length = 0;
      if (!isLong)
        length = first;
      else {
        const lenLen = first & 127;
        if (!lenLen)
          throw new E("tlv.decode(long): indefinite length not supported");
        if (lenLen > 4)
          throw new E("tlv.decode(long): byte length is too big");
        const lengthBytes = data.subarray(pos, pos + lenLen);
        if (lengthBytes.length !== lenLen)
          throw new E("tlv.decode: length bytes not complete");
        if (lengthBytes[0] === 0)
          throw new E("tlv.decode(long): zero leftmost byte");
        for (const b of lengthBytes)
          length = length << 8 | b;
        pos += lenLen;
        if (length < 128)
          throw new E("tlv.decode(long): not minimal encoding");
      }
      const v = data.subarray(pos, pos + length);
      if (v.length !== length)
        throw new E("tlv.decode: wrong value length");
      return { v, l: data.subarray(pos + length) };
    }
  },
  // https://crypto.stackexchange.com/a/57734 Leftmost bit of first byte is 'negative' flag,
  // since we always use positive integers here. It must always be empty:
  // - add zero byte if exists
  // - if next byte doesn't have a flag, leading zero is not allowed (minimal encoding)
  _int: {
    encode(num) {
      const { Err: E } = _DER;
      abignumber(num);
      if (num < _0n5)
        throw new E("integer: negative integers are not allowed");
      let hex = numberToHexUnpadded(num);
      if (Number.parseInt(hex[0], 16) & 8)
        hex = "00" + hex;
      if (hex.length & 1)
        throw new E("unexpected DER parsing assertion: unpadded hex");
      return hex;
    },
    decode(data) {
      const { Err: E } = _DER;
      if (data.length < 1)
        throw new E("invalid signature integer: empty");
      if (data[0] & 128)
        throw new E("invalid signature integer: negative");
      if (data.length > 1 && data[0] === 0 && !(data[1] & 128))
        throw new E("invalid signature integer: unnecessary leading zero");
      return bytesToNumberBE(data);
    }
  },
  toSig(bytes, maxScalarBytes) {
    const { Err: E, _int: int, _tlv: tlv } = _DER;
    if (maxScalarBytes !== void 0) {
      asafenumber(maxScalarBytes, "maxScalarBytes");
      if (maxScalarBytes < 1)
        throw new E("invalid signature: maxScalarBytes must be positive");
    }
    const data = abytes2(bytes, void 0, "signature");
    const { v: seqBytes, l: seqLeftBytes } = tlv.decode(48, data);
    if (seqLeftBytes.length)
      throw new E("invalid signature: left bytes after parsing");
    const { v: rBytes, l: rLeftBytes } = tlv.decode(2, seqBytes);
    const { v: sBytes, l: sLeftBytes } = tlv.decode(2, rLeftBytes);
    if (sLeftBytes.length)
      throw new E("invalid signature: left bytes after parsing");
    if (maxScalarBytes !== void 0 && (rBytes.length > maxScalarBytes || sBytes.length > maxScalarBytes))
      throw new E("invalid signature: integer too large");
    return { r: int.decode(rBytes), s: int.decode(sBytes) };
  },
  hexFromSig(sig) {
    const { _tlv: tlv, _int: int } = _DER;
    validateObject(sig, { r: "bigint", s: "bigint" }, {}, "sig");
    const rs = tlv.encode(2, int.encode(sig.r));
    const ss = tlv.encode(2, int.encode(sig.s));
    const seq = rs + ss;
    return tlv.encode(48, seq);
  }
};
var DER = /* @__PURE__ */ (() => {
  Object.freeze(_DER._tlv);
  Object.freeze(_DER._int);
  return Object.freeze(_DER);
})();

// node_modules/@noble/curves/abstract/weierstrass.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var divNearest = (num, den) => (num + (num >= 0 ? den : -den) / _2n4) / den;
function _splitEndoScalar(k, basis, n) {
  aInRange("scalar", k, _0n6, n);
  const [[a1, b1], [a2, b2]] = basis;
  const c1 = divNearest(b2 * k, n);
  const c2 = divNearest(-b1 * k, n);
  let k1 = k - c1 * a1 - c2 * a2;
  let k2 = -c1 * b1 - c2 * b2;
  const k1neg = k1 < _0n6;
  const k2neg = k2 < _0n6;
  if (k1neg)
    k1 = -k1;
  if (k2neg)
    k2 = -k2;
  const MAX_NUM = bitMask(Math.ceil(bitLen(n) / 2)) + _1n6;
  if (k1 < _0n6 || k1 >= MAX_NUM || k2 < _0n6 || k2 >= MAX_NUM) {
    throw new Error("splitScalar (endomorphism): failed for k");
  }
  return { k1neg, k1, k2neg, k2 };
}
function validateSigFormat(format) {
  if (!["compact", "recovered", "der"].includes(format))
    throw new Error('Signature format must be "compact", "recovered", or "der"');
  return format;
}
function validateSigOpts(opts, def) {
  validateObject(opts);
  const optsn = {};
  for (let optName of Object.keys(def)) {
    optsn[optName] = opts[optName] === void 0 ? def[optName] : opts[optName];
  }
  abool(optsn.lowS, "lowS");
  abool(optsn.prehash, "prehash");
  if (optsn.format !== void 0)
    validateSigFormat(optsn.format);
  return optsn;
}
var _0n6 = /* @__PURE__ */ BigInt(0);
var _1n6 = /* @__PURE__ */ BigInt(1);
var _2n4 = /* @__PURE__ */ BigInt(2);
var _3n2 = /* @__PURE__ */ BigInt(3);
var _4n4 = /* @__PURE__ */ BigInt(4);
function weierstrass(params, extraOpts = {}) {
  const validated = createCurveFields("weierstrass", params, extraOpts);
  const Fp2 = validated.Fp;
  const Fn = validated.Fn;
  let CURVE = validated.CURVE;
  const { h: cofactor, n: CURVE_ORDER } = CURVE;
  validateObject(extraOpts, {}, {
    allowInfinityPoint: "boolean",
    clearCofactor: "function",
    isTorsionFree: "function",
    fromBytes: "function",
    toBytes: "function",
    endo: "object",
    randomBytes: "function"
  });
  const { endo: endoOpts, allowInfinityPoint, clearCofactor, isTorsionFree, fromBytes, toBytes } = extraOpts;
  const randomBytes3 = extraOpts.randomBytes === void 0 ? randomBytes2 : extraOpts.randomBytes;
  if (endoOpts) {
    if (!Fp2.is0(CURVE.a) || typeof endoOpts.beta !== "bigint" || !Array.isArray(endoOpts.basises)) {
      throw new Error('invalid endo: expected "beta": bigint and "basises": array');
    }
  }
  const endo = endoOpts ? {
    beta: endoOpts.beta,
    basises: endoOpts.basises.map((basis) => [...basis])
  } : void 0;
  const lengths = getWLengths(Fp2, Fn);
  function assertCompressionIsSupported() {
    if (!Fp2.isOdd)
      throw new Error("compression is not supported: Field does not have .isOdd()");
  }
  function pointToBytes(_c, point, isCompressed) {
    if (point.is0()) {
      if (!allowInfinityPoint)
        throw new Error("bad point: ZERO");
      return Uint8Array.of(0);
    }
    const { x, y } = point.toAffine();
    const bx = Fp2.toBytes(x);
    abool(isCompressed, "isCompressed");
    if (isCompressed) {
      assertCompressionIsSupported();
      const hasEvenY = !Fp2.isOdd(y);
      return concatBytes2(pprefix(hasEvenY), bx);
    } else {
      return concatBytes2(Uint8Array.of(4), bx, Fp2.toBytes(y));
    }
  }
  function pointFromBytes(bytes) {
    abytes2(bytes, void 0, "Point");
    const { publicKey: comp, publicKeyUncompressed: uncomp } = lengths;
    const length = bytes.length;
    const head = bytes[0];
    const tail = bytes.subarray(1);
    if (allowInfinityPoint && length === 1 && head === 0)
      return { x: Fp2.ZERO, y: Fp2.ZERO };
    if (length === comp && (head === 2 || head === 3)) {
      const x = Fp2.fromBytes(tail);
      if (!Fp2.isValid(x))
        throw new Error("bad point: is not on curve, wrong x");
      const y2 = weierstrassEquation(x);
      let y;
      try {
        y = Fp2.sqrt(y2);
      } catch (sqrtError) {
        const err = sqrtError instanceof Error ? ": " + sqrtError.message : "";
        throw new Error("bad point: is not on curve, sqrt error" + err);
      }
      assertCompressionIsSupported();
      const evenY = Fp2.isOdd(y);
      const evenH = (head & 1) === 1;
      if (evenH !== evenY)
        y = Fp2.neg(y);
      return { x, y };
    } else if (length === uncomp && head === 4) {
      const L2 = Fp2.BYTES;
      const x = Fp2.fromBytes(tail.subarray(0, L2));
      const y = Fp2.fromBytes(tail.subarray(L2, L2 * 2));
      if (!isValidXY(x, y))
        throw new Error("bad point: is not on curve");
      return { x, y };
    } else {
      throw new Error(`bad point: got length ${length}, expected compressed=${comp} or uncompressed=${uncomp}`);
    }
  }
  const encodePoint = toBytes === void 0 ? pointToBytes : toBytes;
  const decodePoint = fromBytes === void 0 ? pointFromBytes : fromBytes;
  const b3 = Fp2.mul(CURVE.b, _3n2);
  const mulA = Fp2.is0(CURVE.a) ? (_) => Fp2.ZERO : (x) => Fp2.mul(CURVE.a, x);
  function weierstrassEquation(x) {
    const x2 = Fp2.sqr(x);
    const x3 = Fp2.mul(x2, x);
    return Fp2.add(Fp2.add(x3, Fp2.mul(x, CURVE.a)), CURVE.b);
  }
  function isValidXY(x, y) {
    const left = Fp2.sqr(y);
    const right = weierstrassEquation(x);
    return Fp2.eql(left, right);
  }
  if (!isValidXY(CURVE.Gx, CURVE.Gy))
    throw new Error("bad curve params: generator point");
  const _4a3 = Fp2.mul(Fp2.pow(CURVE.a, _3n2), _4n4);
  const _27b2 = Fp2.mul(Fp2.sqr(CURVE.b), BigInt(27));
  if (Fp2.is0(Fp2.add(_4a3, _27b2)))
    throw new Error("bad curve params: a or b");
  function acoord(title, n, banZero = false) {
    if (!Fp2.isValid(n) || banZero && Fp2.is0(n))
      throw new Error(`bad point coordinate ${title}`);
    return typeof n === "object" && n !== null ? Fp2.create(n) : n;
  }
  function aprjpoint(other) {
    if (!(other instanceof Point))
      throw new Error("Weierstrass Point expected");
  }
  function splitEndoScalarN(k) {
    if (!endo || !endo.basises)
      throw new Error("no endo");
    return _splitEndoScalar(k, endo.basises, Fn.ORDER);
  }
  function pushWnafPair(points, scalars, p, k) {
    if (!Fn.isValid(k))
      throw new RangeError("invalid scalar: out of range");
    if (endo) {
      const { k1neg, k1, k2neg, k2 } = splitEndoScalarN(k);
      const psi = new Point(Fp2.mul(p.X, endo.beta), p.Y, p.Z);
      points.push(k1neg ? p.negate() : p, k2neg ? psi.negate() : psi);
      scalars.push(k1, k2);
    } else {
      points.push(p);
      scalars.push(k);
    }
  }
  const validityCache = /* @__PURE__ */ new WeakSet();
  class Point {
    static BASE = new Point(CURVE.Gx, CURVE.Gy, Fp2.ONE);
    static ZERO = new Point(Fp2.ZERO, Fp2.ONE, Fp2.ZERO);
    static Fp = Fp2;
    static Fn = Fn;
    X;
    Y;
    Z;
    /** Does NOT validate if the point is valid. Use `.assertValidity()`. */
    constructor(X, Y, Z) {
      this.X = acoord("x", X);
      this.Y = acoord("y", Y, true);
      this.Z = acoord("z", Z);
      Object.freeze(this);
    }
    static CURVE() {
      return CURVE;
    }
    /** Does NOT validate if the point is valid. Use `.assertValidity()`. */
    static fromAffine(p) {
      const { x, y } = p || {};
      if (!p || !Fp2.isValid(x) || !Fp2.isValid(y))
        throw new Error("invalid affine point");
      if (p instanceof Point)
        throw new Error("projective point not allowed");
      if (Fp2.is0(x) && Fp2.is0(y))
        return Point.ZERO;
      return new Point(x, y, Fp2.ONE);
    }
    static fromBytes(bytes) {
      const P = Point.fromAffine(decodePoint(abytes2(bytes, void 0, "point")));
      P.assertValidity();
      return P;
    }
    static fromHex(hex) {
      return Point.fromBytes(hexToBytes2(hex));
    }
    get x() {
      return this.toAffine().x;
    }
    get y() {
      return this.toAffine().y;
    }
    /**
     * @param isLazy - true will defer table computation until the first multiplication
     */
    precompute(windowSize = 6, isLazy = true) {
      wnaf.setWindowSize(this, windowSize);
      if (!isLazy)
        this.multiply(_3n2);
      return this;
    }
    // TODO: return `this`
    /** A point on curve is valid if it conforms to equation. */
    assertValidity() {
      const p = this;
      if (p.is0()) {
        if (allowInfinityPoint && Fp2.is0(p.X) && Fp2.eql(p.Y, Fp2.ONE) && Fp2.is0(p.Z))
          return;
        throw new Error("bad point: ZERO");
      }
      if (validityCache.has(p))
        return;
      const { x, y } = p.toAffine();
      if (!Fp2.isValid(x) || !Fp2.isValid(y))
        throw new Error("bad point: x or y not field elements");
      if (!isValidXY(x, y))
        throw new Error("bad point: equation left != right");
      if (!p.isTorsionFree())
        throw new Error("bad point: not in prime-order subgroup");
      validityCache.add(p);
    }
    hasEvenY() {
      const { y } = this.toAffine();
      if (!Fp2.isOdd)
        throw new Error("Field doesn't support isOdd");
      return !Fp2.isOdd(y);
    }
    /** Compare one point to another. */
    equals(other) {
      aprjpoint(other);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      const { X: X2, Y: Y2, Z: Z2 } = other;
      const U1 = Fp2.eql(Fp2.mul(X1, Z2), Fp2.mul(X2, Z1));
      const U2 = Fp2.eql(Fp2.mul(Y1, Z2), Fp2.mul(Y2, Z1));
      return U1 && U2;
    }
    /** Flips point to one corresponding to (x, -y) in Affine coordinates. */
    negate() {
      return new Point(this.X, Fp2.neg(this.Y), this.Z);
    }
    // Renes-Costello-Batina exception-free doubling formula.
    // There is 30% faster Jacobian formula, but it is not complete.
    // https://eprint.iacr.org/2015/1060, algorithm 3
    // Cost: 8M + 3S + 3*a + 2*b3 + 15add.
    double() {
      const { X: X1, Y: Y1, Z: Z1 } = this;
      let X3 = Fp2.ZERO, Y3 = Fp2.ZERO, Z3 = Fp2.ZERO;
      let t0 = Fp2.mul(X1, X1);
      let t1 = Fp2.mul(Y1, Y1);
      let t2 = Fp2.mul(Z1, Z1);
      let t3 = Fp2.mul(X1, Y1);
      t3 = Fp2.add(t3, t3);
      Z3 = Fp2.mul(X1, Z1);
      Z3 = Fp2.add(Z3, Z3);
      X3 = mulA(Z3);
      Y3 = Fp2.mul(b3, t2);
      Y3 = Fp2.add(X3, Y3);
      X3 = Fp2.sub(t1, Y3);
      Y3 = Fp2.add(t1, Y3);
      Y3 = Fp2.mul(X3, Y3);
      X3 = Fp2.mul(t3, X3);
      Z3 = Fp2.mul(b3, Z3);
      t2 = mulA(t2);
      t3 = Fp2.sub(t0, t2);
      t3 = mulA(t3);
      t3 = Fp2.add(t3, Z3);
      Z3 = Fp2.add(t0, t0);
      t0 = Fp2.add(Z3, t0);
      t0 = Fp2.add(t0, t2);
      t0 = Fp2.mul(t0, t3);
      Y3 = Fp2.add(Y3, t0);
      t2 = Fp2.mul(Y1, Z1);
      t2 = Fp2.add(t2, t2);
      t0 = Fp2.mul(t2, t3);
      X3 = Fp2.sub(X3, t0);
      Z3 = Fp2.mul(t2, t1);
      Z3 = Fp2.add(Z3, Z3);
      Z3 = Fp2.add(Z3, Z3);
      return new Point(X3, Y3, Z3);
    }
    // Renes-Costello-Batina exception-free addition formula.
    // There is 30% faster Jacobian formula, but it is not complete.
    // https://eprint.iacr.org/2015/1060, algorithm 1
    // Cost: 12M + 0S + 3*a + 3*b3 + 23add.
    add(other) {
      aprjpoint(other);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      const { X: X2, Y: Y2, Z: Z2 } = other;
      let X3 = Fp2.ZERO, Y3 = Fp2.ZERO, Z3 = Fp2.ZERO;
      let t0 = Fp2.mul(X1, X2);
      let t1 = Fp2.mul(Y1, Y2);
      let t2 = Fp2.mul(Z1, Z2);
      let t3 = Fp2.add(X1, Y1);
      let t4 = Fp2.add(X2, Y2);
      t3 = Fp2.mul(t3, t4);
      t4 = Fp2.add(t0, t1);
      t3 = Fp2.sub(t3, t4);
      t4 = Fp2.add(X1, Z1);
      let t5 = Fp2.add(X2, Z2);
      t4 = Fp2.mul(t4, t5);
      t5 = Fp2.add(t0, t2);
      t4 = Fp2.sub(t4, t5);
      t5 = Fp2.add(Y1, Z1);
      X3 = Fp2.add(Y2, Z2);
      t5 = Fp2.mul(t5, X3);
      X3 = Fp2.add(t1, t2);
      t5 = Fp2.sub(t5, X3);
      Z3 = mulA(t4);
      X3 = Fp2.mul(b3, t2);
      Z3 = Fp2.add(X3, Z3);
      X3 = Fp2.sub(t1, Z3);
      Z3 = Fp2.add(t1, Z3);
      Y3 = Fp2.mul(X3, Z3);
      t1 = Fp2.add(t0, t0);
      t1 = Fp2.add(t1, t0);
      t2 = mulA(t2);
      t4 = Fp2.mul(b3, t4);
      t1 = Fp2.add(t1, t2);
      t2 = Fp2.sub(t0, t2);
      t2 = mulA(t2);
      t4 = Fp2.add(t4, t2);
      t0 = Fp2.mul(t1, t4);
      Y3 = Fp2.add(Y3, t0);
      t0 = Fp2.mul(t5, t4);
      X3 = Fp2.mul(t3, X3);
      X3 = Fp2.sub(X3, t0);
      t0 = Fp2.mul(t3, t1);
      Z3 = Fp2.mul(t5, Z3);
      Z3 = Fp2.add(Z3, t0);
      return new Point(X3, Y3, Z3);
    }
    subtract(other) {
      aprjpoint(other);
      return this.add(other.negate());
    }
    is0() {
      return this.equals(Point.ZERO);
    }
    /**
     * Constant time multiplication.
     * Uses precomputed tables (signed fixed-window wNAF) when available.
     * Uses scalar blinding and avoids endomorphism splitting in the secret-scalar path.
     * @param scalar - by which the point would be multiplied
     * @returns New point
     */
    multiply(scalar) {
      if (!Fn.isValidNot0(scalar))
        throw new RangeError("invalid scalar: out of range");
      const { p, f } = wnaf.mulSecret(this, scalar, cofactor, normalize);
      return normalize([p, f])[0];
    }
    /**
     * Non-constant-time multiplication. Uses width-4 wNAF with GLV endomorphism splitting
     * when available (two half-width scalars sharing one halved doubling chain).
     * It's faster, but should only be used when you don't care about
     * an exposed secret key e.g. sig verification, which works over *public* keys.
     */
    multiplyUnsafe(scalar) {
      const p = this;
      const sc = scalar;
      if (!Fn.isValid(sc))
        throw new RangeError("invalid scalar: out of range");
      if (sc === _0n6 || p.is0())
        return Point.ZERO;
      if (sc === _1n6)
        return p;
      if (wnaf.hasWindowSize(this))
        return wnaf.mulUnsafe(p, sc, normalize);
      const points = [];
      const scalars = [];
      pushWnafPair(points, scalars, p, sc);
      return mulAddUnsafe(Point, points, scalars);
    }
    /**
     * Non-constant-time double-scalar multiplication `a⋅this + b⋅other` (Strauss–Shamir).
     * Both walks share one doubling chain via {@link mulAddUnsafe}, and GLV endomorphism
     * (when available) halves the chain again by splitting each scalar into two half-width
     * parts. Used by ECDSA verification and public-key recovery for `R = u1⋅G + u2⋅P`.
     * Only for public scalars.
     */
    mulAddUnsafe(a, other, b) {
      aprjpoint(other);
      const points = [];
      const scalars = [];
      pushWnafPair(points, scalars, this, a);
      pushWnafPair(points, scalars, other, b);
      return mulAddUnsafe(Point, points, scalars);
    }
    /**
     * Converts Projective point to affine (x, y) coordinates.
     * (X, Y, Z) ∋ (x=X/Z, y=Y/Z).
     * @param invertedZ - Z^-1 (inverted zero) - optional, precomputation is useful for invertBatch
     */
    toAffine(invertedZ) {
      const p = this;
      let iz = invertedZ;
      if (iz != null && !Fp2.isValid(iz))
        throw new RangeError('"invertedZ" expected valid field element');
      const { X, Y, Z } = p;
      if (Fp2.eql(Z, Fp2.ONE))
        return { x: X, y: Y };
      const is0 = p.is0();
      if (iz == null)
        iz = is0 ? Fp2.ONE : Fp2.inv(Z);
      const x = Fp2.mul(X, iz);
      const y = Fp2.mul(Y, iz);
      const zz = Fp2.mul(Z, iz);
      if (is0)
        return { x: Fp2.ZERO, y: Fp2.ZERO };
      if (!Fp2.eql(zz, Fp2.ONE))
        throw new Error("invZ was invalid");
      return { x, y };
    }
    /**
     * Checks whether Point is free of torsion elements (is in prime subgroup).
     * Always torsion-free for cofactor=1 curves.
     */
    isTorsionFree() {
      if (cofactor === _1n6)
        return true;
      if (isTorsionFree)
        return isTorsionFree(Point, this);
      return wnaf.mulUnsafe(this, CURVE_ORDER).is0();
    }
    clearCofactor() {
      if (cofactor === _1n6)
        return this;
      if (clearCofactor)
        return clearCofactor(Point, this);
      return this.multiplyUnsafe(cofactor);
    }
    isSmallOrder() {
      if (cofactor === _1n6)
        return this.is0();
      return this.clearCofactor().is0();
    }
    toBytes(isCompressed = true) {
      abool(isCompressed, "isCompressed");
      this.assertValidity();
      return encodePoint(Point, this, isCompressed);
    }
    toHex(isCompressed = true) {
      return bytesToHex2(this.toBytes(isCompressed));
    }
    toString() {
      return `<Point ${this.is0() ? "ZERO" : this.toHex()}>`;
    }
  }
  const normalize = (points) => normalizeZ(Point, points);
  const wnaf = new ScalarMultiplier(Point, randomBytes3);
  if (wnaf.bits >= 6)
    Point.BASE.precompute(6);
  Object.freeze(Point.prototype);
  Object.freeze(Point);
  return Point;
}
function pprefix(hasEvenY) {
  return Uint8Array.of(hasEvenY ? 2 : 3);
}
function getWLengths(Fp2, Fn) {
  return {
    secretKey: Fn.BYTES,
    publicKey: 1 + Fp2.BYTES,
    publicKeyUncompressed: 1 + 2 * Fp2.BYTES,
    publicKeyHasPrefix: true,
    // Raw compact `(r || s)` signature width; DER and recovered signatures use
    // different lengths outside this helper.
    signature: 2 * Fn.BYTES
  };
}
function ecdh(Point, ecdhOpts = {}) {
  validatePointCons(Point);
  const { Fn } = Point;
  const randomBytes_ = ecdhOpts.randomBytes === void 0 ? randomBytes2 : ecdhOpts.randomBytes;
  const lengths = Object.assign(getWLengths(Point.Fp, Fn), {
    seed: Math.max(getMinHashLength(Fn.ORDER), 16)
  });
  function isValidSecretKey(secretKey) {
    try {
      const num = Fn.fromBytes(secretKey);
      return Fn.isValidNot0(num);
    } catch (error) {
      return false;
    }
  }
  function isValidPublicKey(publicKey, isCompressed) {
    const { publicKey: comp, publicKeyUncompressed } = lengths;
    try {
      const l = publicKey.length;
      if (isCompressed === true && l !== comp)
        return false;
      if (isCompressed === false && l !== publicKeyUncompressed)
        return false;
      return !Point.fromBytes(publicKey).is0();
    } catch (error) {
      return false;
    }
  }
  function randomSecretKey(seed) {
    seed = seed === void 0 ? randomBytes_(lengths.seed) : seed;
    return mapHashToField(abytes2(seed, lengths.seed, "seed"), Fn.ORDER);
  }
  function getPublicKey(secretKey, isCompressed = true) {
    return Point.BASE.multiply(Fn.fromBytes(secretKey)).toBytes(isCompressed);
  }
  function isProbPub(item) {
    const { secretKey, publicKey, publicKeyUncompressed } = lengths;
    const allowedLengths = Fn._lengths;
    if (!isBytes2(item))
      return void 0;
    const l = abytes2(item, void 0, "key").length;
    const isPub = l === publicKey || l === publicKeyUncompressed;
    const isSec = l === secretKey || !!allowedLengths?.includes(l);
    if (isPub && isSec)
      return void 0;
    return isPub;
  }
  function getSharedSecret(secretKeyA, publicKeyB, isCompressed = true) {
    if (isProbPub(secretKeyA) === true)
      throw new Error("first arg must be private key");
    if (isProbPub(publicKeyB) === false)
      throw new Error("second arg must be public key");
    const s = Fn.fromBytes(secretKeyA);
    const b = Point.fromBytes(publicKeyB);
    if (b.is0())
      throw new Error("invalid public key: point at infinity");
    return b.multiply(s).toBytes(isCompressed);
  }
  const utils = {
    isValidSecretKey,
    isValidPublicKey,
    randomSecretKey
  };
  const keygen = createKeygen(randomSecretKey, getPublicKey);
  Object.freeze(utils);
  Object.freeze(lengths);
  return Object.freeze({ getPublicKey, getSharedSecret, keygen, Point, utils, lengths });
}
function ecdsa(Point, hash, ecdsaOpts = {}) {
  validatePointCons(Point);
  const hash_ = hash;
  ahash(hash_);
  validateObject(ecdsaOpts, {}, {
    hmac: "function",
    lowS: "boolean",
    randomBytes: "function",
    bits2int: "function",
    bits2int_modN: "function"
  });
  const opts = Object.assign({}, ecdsaOpts);
  const randomBytes3 = opts.randomBytes === void 0 ? randomBytes2 : opts.randomBytes;
  const hmac2 = opts.hmac === void 0 ? (key, msg) => hmac(hash_, key, msg) : opts.hmac;
  const { Fp: Fp2, Fn } = Point;
  const { ORDER: CURVE_ORDER, BITS: fnBits } = Fn;
  const blindLength = getMinHashLength(CURVE_ORDER);
  const csprng = probeRandomBytes(randomBytes3, blindLength);
  const { keygen, getPublicKey, getSharedSecret, utils, lengths } = ecdh(Point, opts);
  const defaultSigOpts = {
    prehash: true,
    lowS: typeof opts.lowS === "boolean" ? opts.lowS : true,
    format: "compact",
    extraEntropy: false
  };
  const hasLargeRecoveryLifts = CURVE_ORDER * _2n4 + _1n6 < Fp2.ORDER;
  function isBiggerThanHalfOrder(number) {
    const HALF = CURVE_ORDER >> _1n6;
    return number > HALF;
  }
  function validateRS(title, num) {
    if (!Fn.isValidNot0(num))
      throw new Error(`invalid signature ${title}: out of range 1..Point.Fn.ORDER`);
    return num;
  }
  function assertFieldSignIsSupported() {
    if (!Fp2.isOdd)
      throw new Error("Field doesn't support isOdd");
  }
  function getRecoveryBit(x, y, r) {
    assertFieldSignIsSupported();
    return (x === r ? 0 : 2) | Number(Fp2.isOdd(y));
  }
  function assertRecoverableCurve() {
    if (hasLargeRecoveryLifts)
      throw new Error('"recovered" sig type is not supported for cofactor >2 curves');
  }
  function validateSigLength(bytes, format) {
    validateSigFormat(format);
    const size = lengths.signature;
    const sizer = format === "compact" ? size : format === "recovered" ? size + 1 : void 0;
    return abytes2(bytes, sizer);
  }
  class Signature {
    r;
    s;
    recovery;
    constructor(r, s, recovery) {
      this.r = validateRS("r", r);
      this.s = validateRS("s", s);
      if (recovery != null) {
        assertRecoverableCurve();
        if (![0, 1, 2, 3].includes(recovery))
          throw new Error("invalid recovery id");
        this.recovery = recovery;
      }
      Object.freeze(this);
    }
    static fromBytes(bytes, format = defaultSigOpts.format) {
      validateSigLength(bytes, format);
      let recid;
      if (format === "der") {
        if (bytes.length > 2 * Fn.BYTES + 16)
          throw new DER.Err("invalid signature: DER signature too long");
        const { r: r2, s: s2 } = DER.toSig(abytes2(bytes), Fn.BYTES + 1);
        return new Signature(r2, s2);
      }
      if (format === "recovered") {
        recid = bytes[0];
        format = "compact";
        bytes = bytes.subarray(1);
      }
      const L2 = lengths.signature / 2;
      const r = bytes.subarray(0, L2);
      const s = bytes.subarray(L2, L2 * 2);
      return new Signature(Fn.fromBytes(r), Fn.fromBytes(s), recid);
    }
    static fromHex(hex, format) {
      return this.fromBytes(hexToBytes2(hex), format);
    }
    assertRecovery() {
      const { recovery } = this;
      if (recovery == null)
        throw new Error("invalid recovery id: must be present");
      return recovery;
    }
    addRecoveryBit(recovery) {
      return new Signature(this.r, this.s, recovery);
    }
    // Unlike the top-level helper below, this method expects a digest that has
    // already been hashed to the curve's message representative.
    recoverPublicKey(messageHash) {
      const { r, s } = this;
      const recovery = this.assertRecovery();
      const radj = recovery === 2 || recovery === 3 ? r + CURVE_ORDER : r;
      if (!Fp2.isValid(radj))
        throw new Error("invalid recovery id: sig.r+curve.n != R.x");
      const x = Fp2.toBytes(radj);
      const R = Point.fromBytes(concatBytes2(pprefix((recovery & 1) === 0), x));
      const ir = Fn.inv(radj);
      const h = bits2int_modN(abytes2(messageHash, void 0, "msgHash"));
      const u1 = Fn.create(-h * ir);
      const u2 = Fn.create(s * ir);
      const Q = Point.BASE.mulAddUnsafe(u1, R, u2);
      if (Q.is0())
        throw new Error("invalid recovery: point at infinify");
      Q.assertValidity();
      return Q;
    }
    // Signatures should be low-s, to prevent malleability.
    hasHighS() {
      return isBiggerThanHalfOrder(this.s);
    }
    toBytes(format = defaultSigOpts.format) {
      validateSigFormat(format);
      if (format === "der")
        return hexToBytes2(DER.hexFromSig(this));
      const { r, s } = this;
      const rb = Fn.toBytes(r);
      const sb = Fn.toBytes(s);
      if (format === "recovered") {
        assertRecoverableCurve();
        return concatBytes2(Uint8Array.of(this.assertRecovery()), rb, sb);
      }
      return concatBytes2(rb, sb);
    }
    toHex(format) {
      return bytesToHex2(this.toBytes(format));
    }
  }
  Object.freeze(Signature.prototype);
  Object.freeze(Signature);
  const bits2int = opts.bits2int === void 0 ? function bits2int_def(bytes) {
    if (bytes.length > 8192)
      throw new Error("input is too large");
    const num = bytesToNumberBE(bytes);
    const delta = bytes.length * 8 - fnBits;
    return delta > 0 ? num >> BigInt(delta) : num;
  } : opts.bits2int;
  const bits2int_modN = opts.bits2int_modN === void 0 ? function bits2int_modN_def(bytes) {
    return Fn.create(bits2int(bytes));
  } : opts.bits2int_modN;
  const ORDER_MASK = bitMask(fnBits);
  function int2octets(num) {
    aInRange("num < 2^" + fnBits, num, _0n6, ORDER_MASK);
    return Fn.toBytes(num);
  }
  function validateMsgAndHash(message, prehash) {
    abytes2(message, void 0, "message");
    return prehash ? abytes2(hash_(message), void 0, "prehashed message") : message;
  }
  function prepSig(message, secretKey, opts2) {
    const { lowS, prehash, extraEntropy } = validateSigOpts(opts2, defaultSigOpts);
    message = validateMsgAndHash(message, prehash);
    const h1int = bits2int_modN(message);
    const d = Fn.fromBytes(secretKey);
    if (!Fn.isValidNot0(d))
      throw new Error("invalid private key");
    const seedArgs = [int2octets(d), int2octets(h1int)];
    if (extraEntropy != null && extraEntropy !== false) {
      const e = extraEntropy === true ? randomBytes3(lengths.secretKey) : extraEntropy;
      seedArgs.push(abytes2(e, void 0, "extraEntropy"));
    }
    const seed = concatBytes2(...seedArgs);
    const m = h1int;
    function k2sig(kBytes) {
      const k = bits2int(kBytes);
      if (!Fn.isValidNot0(k))
        return;
      const q = Point.BASE.multiply(k).toAffine();
      const r = Fn.create(q.x);
      if (r === _0n6)
        return;
      let s;
      if (csprng !== void 0) {
        const b = bytesToNumberBE(mapHashToField(csprng(blindLength), CURVE_ORDER));
        const ibk = Fn.inv(Fn.mul(b, k));
        const bm = Fn.mul(b, m);
        const bd = Fn.mul(b, d);
        s = Fn.create(ibk * Fn.create(bm + bd * r));
      } else {
        const ik = invertCt(k, CURVE_ORDER);
        s = Fn.create(ik * Fn.create(m + r * d));
      }
      if (s === _0n6)
        return;
      let recovery = getRecoveryBit(q.x, q.y, r);
      let normS = s;
      if (lowS && isBiggerThanHalfOrder(s)) {
        normS = Fn.neg(s);
        recovery ^= 1;
      }
      return new Signature(r, normS, hasLargeRecoveryLifts ? void 0 : recovery);
    }
    return { seed, k2sig };
  }
  function sign(message, secretKey, opts2 = {}) {
    const { seed, k2sig } = prepSig(message, secretKey, opts2);
    const drbg = createHmacDrbg(hash_.outputLen, Fn.BYTES, hmac2);
    const sig = drbg(seed, k2sig);
    return sig.toBytes(opts2.format);
  }
  function verify(signature, message, publicKey, opts2 = {}) {
    const { lowS, prehash, format } = validateSigOpts(opts2, defaultSigOpts);
    publicKey = abytes2(publicKey, void 0, "publicKey");
    message = validateMsgAndHash(message, prehash);
    if (!isBytes2(signature)) {
      const end = signature instanceof Signature ? ", use sig.toBytes()" : "";
      throw new Error("verify expects Uint8Array signature" + end);
    }
    validateSigLength(signature, format);
    try {
      const sig = Signature.fromBytes(signature, format);
      const P = Point.fromBytes(publicKey);
      if (P.is0())
        return false;
      if (lowS && sig.hasHighS())
        return false;
      const { r, s } = sig;
      const h = bits2int_modN(message);
      const is = Fn.inv(s);
      const u1 = Fn.create(h * is);
      const u2 = Fn.create(r * is);
      const R = Point.BASE.mulAddUnsafe(u1, P, u2);
      if (R.is0())
        return false;
      const q = R.toAffine();
      const v = Fn.create(q.x);
      if (v !== r)
        return false;
      if (format === "recovered" && sig.recovery !== getRecoveryBit(q.x, q.y, r))
        return false;
      return true;
    } catch (e) {
      return false;
    }
  }
  function recoverPublicKey(signature, message, opts2 = {}) {
    const { prehash } = validateSigOpts(opts2, defaultSigOpts);
    message = validateMsgAndHash(message, prehash);
    return Signature.fromBytes(signature, "recovered").recoverPublicKey(message).toBytes();
  }
  return Object.freeze({
    keygen,
    getPublicKey,
    getSharedSecret,
    utils,
    lengths,
    Point,
    sign,
    verify,
    recoverPublicKey,
    Signature,
    hash: hash_
  });
}

// node_modules/@noble/curves/nist.js
/*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) */
var p256_CURVE = /* @__PURE__ */ (() => ({
  p: BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff"),
  n: BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551"),
  h: BigInt(1),
  a: BigInt("0xffffffff00000001000000000000000000000000fffffffffffffffffffffffc"),
  b: BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b"),
  Gx: BigInt("0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296"),
  Gy: BigInt("0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5")
}))();
var p384_CURVE = /* @__PURE__ */ (() => ({
  p: BigInt("0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000ffffffff"),
  n: BigInt("0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973"),
  h: BigInt(1),
  a: BigInt("0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000fffffffc"),
  b: BigInt("0xb3312fa7e23ee7e4988e056be3f82d19181d9c6efe8141120314088f5013875ac656398d8a2ed19d2a85c8edd3ec2aef"),
  Gx: BigInt("0xaa87ca22be8b05378eb1c71ef320ad746e1d3b628ba79b9859f741e082542a385502f25dbf55296c3a545e3872760ab7"),
  Gy: BigInt("0x3617de4a96262c6f5d9e98bf9292dc29f8f41dbd289a147ce9da3113b5f0b8c00a60b1ce1d7e819d7a431d7c90ea0e5f")
}))();
var p521_CURVE = /* @__PURE__ */ (() => ({
  p: BigInt("0x1ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"),
  n: BigInt("0x01fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa51868783bf2f966b7fcc0148f709a5d03bb5c9b8899c47aebb6fb71e91386409"),
  h: BigInt(1),
  a: BigInt("0x1fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffc"),
  b: BigInt("0x0051953eb9618e1c9a1f929a21a0b68540eea2da725b99b315f3b8b489918ef109e156193951ec7e937b1652c0bd3bb1bf073573df883d2c34f1ef451fd46b503f00"),
  Gx: BigInt("0x00c6858e06b70404e9cd9e3ecb662395b4429c648139053fb521f828af606b4d3dbaa14b5e77efe75928fe1dc127a2ffa8de3348b3c1856a429bf97e7e31c2e5bd66"),
  Gy: BigInt("0x011839296a789a3bc0045c8a5fb42c7d1bd998f54449579b446817afbd17273e662c97ee72995ef42640c550b9013fad0761353c7086a272c24088be94769fd16650")
}))();
var p256_Point = /* @__PURE__ */ weierstrass(p256_CURVE);
var p256 = /* @__PURE__ */ ecdsa(p256_Point, sha256);
var p384_Point = /* @__PURE__ */ weierstrass(p384_CURVE);
var p384 = /* @__PURE__ */ ecdsa(p384_Point, sha384);
var p521_Point = /* @__PURE__ */ weierstrass(p521_CURVE);
var p521 = /* @__PURE__ */ ecdsa(p521_Point, sha512);

// src/x509.ts
var OID = {
  rsaEncryption: "1.2.840.113549.1.1.1",
  sha256WithRSA: "1.2.840.113549.1.1.11",
  sha384WithRSA: "1.2.840.113549.1.1.12",
  sha512WithRSA: "1.2.840.113549.1.1.13",
  rsassaPss: "1.2.840.113549.1.1.10",
  mgf1: "1.2.840.113549.1.1.8",
  ecPublicKey: "1.2.840.10045.2.1",
  ecdsaSha256: "1.2.840.10045.4.3.2",
  ecdsaSha384: "1.2.840.10045.4.3.3",
  ecdsaSha512: "1.2.840.10045.4.3.4",
  p256: "1.2.840.10045.3.1.7",
  p384: "1.3.132.0.34",
  p521: "1.3.132.0.35",
  ed25519: "1.3.101.112",
  sha1: "1.3.14.3.2.26",
  sha256: "2.16.840.1.101.3.4.2.1",
  sha384: "2.16.840.1.101.3.4.2.2",
  sha512: "2.16.840.1.101.3.4.2.3",
  basicConstraints: "2.5.29.19",
  keyUsage: "2.5.29.15",
  extKeyUsage: "2.5.29.37",
  subjectKeyIdentifier: "2.5.29.14",
  authorityKeyIdentifier: "2.5.29.35",
  subjectAltName: "2.5.29.17",
  crlDistributionPoints: "2.5.29.31",
  authorityInfoAccess: "1.3.6.1.5.5.7.1.1",
  crlNumber: "2.5.29.20",
  crlReason: "2.5.29.21",
  timeStamping: "1.3.6.1.5.5.7.3.8"
};
function hashNameOf(o) {
  return o === OID.sha256 ? "SHA-256" : o === OID.sha384 ? "SHA-384" : o === OID.sha512 ? "SHA-512" : void 0;
}
function parseExtensions(t) {
  const out = /* @__PURE__ */ new Map();
  for (const ext of sequence(t, "Extensions")) {
    const parts = sequence(ext, "Extension");
    const id = oid(parts[0]);
    let critical = false;
    let i = 1;
    if (isUniversal(parts[1], UNIVERSAL.BOOLEAN)) {
      critical = boolean(parts[1]);
      if (!critical) fail("x509.der", "X.690 DER", "DEFAULT FALSE must be omitted");
      i = 2;
    }
    const value = octetString(parts[i], "extnValue");
    if (parts.length !== i + 1) fail("x509.extension", "RFC 5280", "Malformed extension");
    if (out.has(id)) fail("x509.extension", "RFC 5280", "Duplicate extension");
    out.set(id, { critical, value });
  }
  return out;
}
function parseCertificate(der) {
  const top = sequence(parseDer(der), "Certificate");
  if (top.length !== 3) fail("x509.structure", "RFC 5280", "Certificate must have three parts");
  const [tbsT, sigAlgT, sigT] = top;
  const tbs = sequence(tbsT, "TBSCertificate");
  let i = 0;
  let version = 1;
  if (isContext(tbs[0], 0)) {
    version = smallInt(children(tbs[0])[0], "version") + 1;
    i = 1;
  }
  const serial = integerBytes(tbs[i++], "serialNumber");
  const tbsSignatureAlgorithm = algorithmId(tbs[i++]);
  const issuerT = tbs[i++];
  const validity = sequence(tbs[i++], "Validity");
  const subjectT = tbs[i++];
  const spkiT = tbs[i++];
  if (!isUniversal(issuerT, UNIVERSAL.SEQUENCE) || !isUniversal(subjectT, UNIVERSAL.SEQUENCE) || !spkiT) {
    fail("x509.structure", "RFC 5280", "Malformed TBSCertificate");
  }
  const spkiParts = sequence(spkiT, "SubjectPublicKeyInfo");
  const publicKeyAlgorithm = algorithmId(spkiParts[0]);
  const publicKey = bitStringBytes(spkiParts[1], "subjectPublicKey");
  let extensions = /* @__PURE__ */ new Map();
  for (; i < tbs.length; i++) {
    const t = tbs[i];
    if (isContext(t, 1) || isContext(t, 2)) continue;
    if (isContext(t, 3)) extensions = parseExtensions(children(t)[0]);
    else fail("x509.structure", "RFC 5280", "Unexpected TBSCertificate field");
  }
  return {
    der,
    tbs: tbsT.bytes,
    version,
    serial,
    tbsSignatureAlgorithm,
    signatureAlgorithm: algorithmId(sigAlgT),
    signature: bitStringBytes(sigT, "signatureValue"),
    issuer: issuerT.bytes,
    subject: subjectT.bytes,
    notBefore: time(validity[0], "notBefore"),
    notAfter: time(validity[1], "notAfter"),
    spki: spkiT.bytes,
    publicKeyAlgorithm,
    publicKey,
    extensions
  };
}
function basicConstraints(cert) {
  const e = cert.extensions.get(OID.basicConstraints);
  if (!e) return void 0;
  const parts = sequence(parseDer(e.value), "BasicConstraints");
  let ca = false;
  let i = 0;
  if (isUniversal(parts[0], UNIVERSAL.BOOLEAN)) {
    ca = boolean(parts[0]);
    i = 1;
  }
  return parts[i] ? { ca, pathLen: smallInt(parts[i], "pathLenConstraint") } : { ca };
}
function keyUsage(cert) {
  const e = cert.extensions.get(OID.keyUsage);
  return e ? bitStringBits(parseDer(e.value)) : void 0;
}
function extKeyUsage(cert) {
  const e = cert.extensions.get(OID.extKeyUsage);
  if (!e) return void 0;
  return { critical: e.critical, purposes: sequence(parseDer(e.value), "ExtKeyUsage").map((t) => oid(t)) };
}
function subjectKeyIdentifier(cert) {
  const e = cert.extensions.get(OID.subjectKeyIdentifier);
  return e ? octetString(parseDer(e.value)) : void 0;
}
var PROCESSED_CERT_EXTENSIONS = /* @__PURE__ */ new Set([
  OID.basicConstraints,
  OID.keyUsage,
  OID.extKeyUsage,
  OID.subjectKeyIdentifier,
  OID.authorityKeyIdentifier,
  OID.subjectAltName
]);
function parseCrl(der) {
  const top = sequence(parseDer(der), "CertificateList");
  if (top.length !== 3) fail("x509.crl", "RFC 5280", "CRL must have three parts");
  const [tbsT, sigAlgT, sigT] = top;
  const tbs = sequence(tbsT, "TBSCertList");
  let i = 0;
  if (isUniversal(tbs[0], UNIVERSAL.INTEGER)) {
    const v = smallInt(tbs[0], "version");
    if (v !== 1) fail("x509.crl", "RFC 5280", "Unsupported CRL version");
    i = 1;
  }
  const tbsSignatureAlgorithm = algorithmId(tbs[i++]);
  const issuerT = tbs[i++];
  if (!isUniversal(issuerT, UNIVERSAL.SEQUENCE)) fail("x509.crl", "RFC 5280", "Malformed CRL issuer");
  const thisUpdate = time(tbs[i++], "thisUpdate");
  let nextUpdate;
  const t = tbs[i];
  if (t && t.cls === 0 && (t.tag === UNIVERSAL.UTCTime || t.tag === UNIVERSAL.GeneralizedTime)) {
    nextUpdate = time(t, "nextUpdate");
    i++;
  }
  const revoked = [];
  let unprocessed = false;
  if (isUniversal(tbs[i], UNIVERSAL.SEQUENCE)) {
    for (const entry of sequence(tbs[i], "revokedCertificates")) {
      const parts = sequence(entry, "RevokedCertificate");
      revoked.push({ serial: integerBytes(parts[0], "userCertificate"), revocationDate: time(parts[1], "revocationDate") });
      if (parts[2]) {
        for (const [id, ext] of parseExtensions(parts[2])) if (ext.critical && id !== OID.crlReason) unprocessed = true;
      }
    }
    i++;
  }
  let extensions = /* @__PURE__ */ new Map();
  if (isContext(tbs[i], 0)) {
    extensions = parseExtensions(children(tbs[i])[0]);
    i++;
  }
  if (i !== tbs.length) fail("x509.crl", "RFC 5280", "Unexpected TBSCertList field");
  for (const [id, ext] of extensions) if (ext.critical && id !== OID.crlNumber && id !== OID.authorityKeyIdentifier) unprocessed = true;
  return {
    der,
    tbs: tbsT.bytes,
    tbsSignatureAlgorithm,
    signatureAlgorithm: algorithmId(sigAlgT),
    signature: bitStringBytes(sigT, "signatureValue"),
    issuer: issuerT.bytes,
    thisUpdate,
    ...nextUpdate ? { nextUpdate } : {},
    revoked,
    extensions,
    hasUnprocessedCritical: unprocessed
  };
}
function pemBlocks(text, label) {
  const re = new RegExp(`-----BEGIN ${label}-----([\\s\\S]*?)-----END ${label}-----`, "g");
  const out = [];
  for (const m of text.matchAll(re)) out.push(base64DecodeStandard(m[1] ?? ""));
  return out;
}
function toDerList(input, label) {
  if (typeof input === "string") return pemBlocks(input, label);
  if (input[0] === 48) return [input];
  return pemBlocks(new TextDecoder().decode(input), label);
}
function subtle() {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("WebCrypto subtle API is unavailable");
  return s;
}
function buf(b) {
  return b.slice().buffer;
}
function ecdsaDerToRaw(sig, size) {
  try {
    const [r, s] = sequence(parseDer(sig), "ECDSA-Sig-Value").map((t) => integerBytes(t));
    if (!r || !s) return null;
    const out = new Uint8Array(size * 2);
    const put = (v, o) => {
      const trimmed = v[0] === 0 ? v.subarray(1) : v;
      if (trimmed.length > size) throw new RangeError("ECDSA integer too large");
      out.set(trimmed, o + size - trimmed.length);
    };
    put(r, 0);
    put(s, size);
    return out;
  } catch {
    return null;
  }
}
function pssParams(params) {
  let hash;
  let mgfHash;
  let saltLength = 20;
  if (!params) return null;
  for (const p of sequence(params, "RSASSA-PSS-params")) {
    const inner = children(p)[0];
    if (isContext(p, 0)) hash = hashNameOf(algorithmId(inner).oid);
    else if (isContext(p, 1)) {
      const mgf = algorithmId(inner);
      if (mgf.oid !== OID.mgf1) return null;
      mgfHash = hashNameOf(algorithmId(mgf.params).oid);
    } else if (isContext(p, 2)) saltLength = smallInt(inner, "saltLength");
    else if (isContext(p, 3)) {
      if (smallInt(inner, "trailerField") !== 1) return null;
    }
  }
  if (!hash || hash !== mgfHash) return null;
  return { hash, saltLength };
}
async function verifySignature(spki, keyAlgorithm, sigAlgorithm, data, signature, digestHash) {
  try {
    const s = sigAlgorithm.oid;
    if (s === OID.ed25519) {
      if (keyAlgorithm.oid !== OID.ed25519) return false;
      const keyBits = bitStringBytes(sequence(parseDer(spki), "SPKI")[1]);
      return ed25519.verify(signature, data, keyBits, { zip215: false });
    }
    let rsaHash;
    if (s === OID.sha256WithRSA) rsaHash = "SHA-256";
    else if (s === OID.sha384WithRSA) rsaHash = "SHA-384";
    else if (s === OID.sha512WithRSA) rsaHash = "SHA-512";
    else if (s === OID.rsaEncryption) rsaHash = digestHash;
    if (rsaHash) {
      if (keyAlgorithm.oid !== OID.rsaEncryption) return false;
      const key = await subtle().importKey("spki", buf(spki), { name: "RSASSA-PKCS1-v1_5", hash: rsaHash }, false, ["verify"]);
      return await subtle().verify("RSASSA-PKCS1-v1_5", key, buf(signature), buf(data));
    }
    if (s === OID.rsassaPss) {
      const p = pssParams(sigAlgorithm.params);
      if (!p || keyAlgorithm.oid !== OID.rsaEncryption && keyAlgorithm.oid !== OID.rsassaPss) return false;
      const key = await subtle().importKey("spki", buf(spki), { name: "RSA-PSS", hash: p.hash }, false, ["verify"]);
      return await subtle().verify({ name: "RSA-PSS", saltLength: p.saltLength }, key, buf(signature), buf(data));
    }
    let ecHash;
    if (s === OID.ecdsaSha256) ecHash = "SHA-256";
    else if (s === OID.ecdsaSha384) ecHash = "SHA-384";
    else if (s === OID.ecdsaSha512) ecHash = "SHA-512";
    if (ecHash) {
      if (keyAlgorithm.oid !== OID.ecPublicKey || !keyAlgorithm.params) return false;
      const curveOid = oid(keyAlgorithm.params);
      const curve = curveOid === OID.p256 ? "P-256" : curveOid === OID.p384 ? "P-384" : curveOid === OID.p521 ? "P-521" : void 0;
      if (!curve) return false;
      const size = curve === "P-256" ? 32 : curve === "P-384" ? 48 : 66;
      const raw = ecdsaDerToRaw(signature, size);
      if (!raw) return false;
      const key = await subtle().importKey("spki", buf(spki), { name: "ECDSA", namedCurve: curve }, false, ["verify"]);
      try {
        return await subtle().verify({ name: "ECDSA", hash: ecHash }, key, buf(raw), buf(data));
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "NotSupportedError") throw error;
        const verifier = curve === "P-256" ? p256 : curve === "P-384" ? p384 : p521;
        const hash = ecHash === "SHA-256" ? sha256 : ecHash === "SHA-384" ? sha384 : sha512;
        const point = bitStringBytes(sequence(parseDer(spki), "SPKI")[1]);
        return verifier.verify(raw, hash(data), point, { prehash: false, lowS: false });
      }
    }
    return false;
  } catch {
    return false;
  }
}
function verifySignedBy(tbs, sigAlg, signature, issuer) {
  return verifySignature(issuer.spki, issuer.publicKeyAlgorithm, sigAlg, tbs, signature);
}
function sameAlgorithm(a, b) {
  if (a.oid !== b.oid) return false;
  if (!a.params || !b.params) return !a.params && !b.params;
  return equalBytes(a.params.bytes, b.params.bytes);
}

// src/timestamp.ts
var TSP = {
  signedData: "1.2.840.113549.1.7.2",
  tstInfo: "1.2.840.113549.1.9.16.1.4",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  signingCertificate: "1.2.840.113549.1.9.16.2.12",
  signingCertificateV2: "1.2.840.113549.1.9.16.2.47"
};
var REQ4 = "\xA76.8, RFC 3161";
function parseTstInfo(der) {
  const parts = sequence(parseDer(der), "TSTInfo");
  let i = 0;
  const version = smallInt(parts[i++], "TSTInfo.version");
  if (version !== 1) fail("timestamp.tstinfo", REQ4, "TSTInfo version must be 1");
  const policy = oid(parts[i++], "policy");
  const mi = sequence(parts[i++], "MessageImprint");
  if (mi.length !== 2) fail("timestamp.tstinfo", REQ4, "Malformed MessageImprint");
  const imprintAlgorithm = algorithmId(mi[0]);
  const imprint = octetString(mi[1], "hashedMessage");
  const serial = integerBytes(parts[i++], "serialNumber");
  const genTime = time(parts[i++], "genTime");
  if (!isUniversal(parts[i - 1], UNIVERSAL.GeneralizedTime)) fail("timestamp.tstinfo", REQ4, "genTime must be GeneralizedTime");
  let accuracySeconds;
  if (isUniversal(parts[i], UNIVERSAL.SEQUENCE)) {
    let seconds = 0;
    let millis = 0;
    let micros = 0;
    for (const a of sequence(parts[i], "Accuracy")) {
      if (isUniversal(a, UNIVERSAL.INTEGER)) seconds = smallInt(a, "seconds");
      else if (isContext(a, 0)) millis = smallInt(a, "millis", true);
      else if (isContext(a, 1)) micros = smallInt(a, "micros", true);
      else fail("timestamp.tstinfo", REQ4, "Malformed Accuracy");
    }
    if (millis > 999 || micros > 999) fail("timestamp.tstinfo", REQ4, "Accuracy millis/micros out of range");
    accuracySeconds = seconds + millis / 1e3 + micros / 1e6;
    i++;
  }
  if (isUniversal(parts[i], UNIVERSAL.BOOLEAN)) {
    if (!boolean(parts[i])) fail("timestamp.der", "X.690 DER", "ordering DEFAULT FALSE must be omitted");
    i++;
  }
  if (isUniversal(parts[i], UNIVERSAL.INTEGER)) {
    integerBytes(parts[i], "nonce");
    i++;
  }
  let tsaName;
  if (isContext(parts[i], 0)) {
    const gn = children(parts[i])[0];
    if (gn && isContext(gn, 4)) {
      const nameT = children(gn)[0];
      if (nameT) tsaName = renderName(nameT.bytes);
    } else if (gn && gn.cls === 2 && !gn.constructed) {
      tsaName = new TextDecoder().decode(gn.content);
    }
    i++;
  }
  if (isContext(parts[i], 1)) {
    for (const ext of children(parts[i])) {
      const e = sequence(ext, "Extension");
      if (e.length === 3 && boolean(e[1])) fail("timestamp.tstinfo", REQ4, "Unsupported critical TSTInfo extension");
    }
    i++;
  }
  if (i !== parts.length) fail("timestamp.tstinfo", REQ4, "Unexpected TSTInfo field");
  return {
    policy,
    imprintAlgorithm,
    imprint,
    serial,
    genTime,
    ...accuracySeconds !== void 0 ? { accuracySeconds } : {},
    ...tsaName !== void 0 ? { tsaName } : {}
  };
}
function parseResponse(der, maxCerts) {
  const resp = sequence(parseDer(der), "TimeStampResp");
  if (resp.length < 1 || resp.length > 2) fail("timestamp.structure", REQ4, "Malformed TimeStampResp");
  const statusInfo = sequence(resp[0], "PKIStatusInfo");
  const status = smallInt(statusInfo[0], "PKIStatus");
  if (status !== 0 && status !== 1)
    fail("timestamp.status", REQ4, "Response status is not granted or grantedWithMods", { observed: status });
  if (!resp[1]) fail("timestamp.no_token", REQ4, "Granted response has no TimeStampToken");
  const ci = sequence(resp[1], "ContentInfo");
  if (ci.length !== 2 || oid(ci[0]) !== TSP.signedData || !isContext(ci[1], 0))
    fail("timestamp.structure", REQ4, "TimeStampToken must be CMS SignedData");
  const sdT = children(ci[1]);
  if (sdT.length !== 1) fail("timestamp.structure", REQ4, "Malformed ContentInfo");
  const sd = sequence(sdT[0], "SignedData");
  let i = 0;
  smallInt(sd[i++], "SignedData.version");
  setOf(sd[i++], "digestAlgorithms");
  const eci = sequence(sd[i++], "EncapsulatedContentInfo");
  if (oid(eci[0]) !== TSP.tstInfo) fail("timestamp.structure", REQ4, "eContentType must be id-ct-TSTInfo");
  if (!isContext(eci[1], 0) || eci.length !== 2) fail("timestamp.structure", REQ4, "eContent missing");
  const tstInfoDer = octetString(children(eci[1])[0], "eContent");
  const certificates = [];
  if (isContext(sd[i], 0)) {
    for (const c of children(sd[i])) {
      if (!isUniversal(c, UNIVERSAL.SEQUENCE)) continue;
      if (certificates.length >= maxCerts) fail("timestamp.certificates", "\xA76", "Too many certificates in token");
      certificates.push(parseCertificate(c.bytes));
    }
    i++;
  }
  if (isContext(sd[i], 1)) i++;
  const signerInfos = setOf(sd[i++], "signerInfos");
  if (i !== sd.length) fail("timestamp.structure", REQ4, "Unexpected SignedData field");
  if (signerInfos.length !== 1) fail("timestamp.structure", REQ4, "TimeStampToken must have exactly one signer");
  return {
    statusOk: true,
    signedData: sd,
    tstInfoDer,
    tstInfo: parseTstInfo(tstInfoDer),
    certificates,
    signerInfo: sequence(signerInfos[0], "SignerInfo")
  };
}
function digest(hash, data) {
  return hash === "SHA-256" ? sha2562(data) : hash === "SHA-384" ? sha3842(data) : sha5122(data);
}
function parseIssuerSerial(t) {
  if (!t) return void 0;
  const parts = sequence(t, "IssuerSerial");
  const names = sequence(parts[0], "GeneralNames");
  const dir = names.find((n) => isContext(n, 4));
  const nameT = dir ? children(dir)[0] : void 0;
  if (!nameT) fail("timestamp.ess", REQ4, "IssuerSerial must contain a directoryName");
  return { issuer: nameT.bytes, serial: integerBytes(parts[1], "serialNumber") };
}
function parseEss(attr, v2) {
  const sc = sequence(attr, v2 ? "SigningCertificateV2" : "SigningCertificate");
  const certs = sequence(sc[0], "certs");
  const first = certs[0];
  if (!first) fail("timestamp.ess", REQ4, "ESS certs must not be empty");
  const parts = sequence(first, "ESSCertID");
  let i = 0;
  let hashKind = v2 ? "SHA-256" : "SHA-1";
  if (v2 && isUniversal(parts[0], UNIVERSAL.SEQUENCE)) {
    const h = hashNameOf(algorithmId(parts[0]).oid);
    if (!h) fail("timestamp.ess", REQ4, "Unsupported ESSCertIDv2 hash algorithm");
    hashKind = h;
    i = 1;
  }
  const hash = octetString(parts[i++], "certHash");
  const issuerSerial = parseIssuerSerial(parts[i]);
  return { hash, hashKind, ...issuerSerial ? { issuerSerial } : {} };
}
function isTrustAnchor(cert, anchors) {
  return anchors.some((a) => equalBytes(a.der, cert.der));
}
function checkValidityAt(cert, at, what) {
  if (!instantLE(cert.notBefore.instant, at) || !instantLE(at, cert.notAfter.instant)) {
    fail("timestamp.cert_validity", "RFC 5280", `${what} certificate is not valid at the required time`, {
      observed: renderName(cert.subject)
    });
  }
}
function checkCriticalExtensions(cert) {
  for (const [id, ext] of cert.extensions) {
    if (ext.critical && !PROCESSED_CERT_EXTENSIONS.has(id))
      fail("timestamp.cert_extension", "RFC 5280", "Unprocessed critical certificate extension", { observed: id });
  }
}
async function buildChain(leaf, pool, anchors, maxLen) {
  const path = [leaf];
  let current = leaf;
  for (let depth = 0; depth < maxLen; depth++) {
    if (isTrustAnchor(current, anchors)) return path;
    const issuers = [...anchors, ...pool].filter((c) => equalBytes(c.subject, current.issuer) && !equalBytes(c.der, current.der));
    let next;
    for (const candidate of issuers) {
      if (!sameAlgorithm(current.signatureAlgorithm, current.tbsSignatureAlgorithm)) {
        fail("timestamp.cert_algorithm", "RFC 5280", "Certificate signature algorithm fields differ");
      }
      if (await verifySignedBy(current.tbs, current.signatureAlgorithm, current.signature, candidate)) {
        next = candidate;
        break;
      }
    }
    if (!next) {
      if (issuers.some((c) => isTrustAnchor(c, anchors)))
        fail("timestamp.cert_signature", "RFC 5280", "Certificate signature does not verify under its trust anchor issuer");
      return null;
    }
    path.push(next);
    current = next;
  }
  return isTrustAnchor(current, anchors) ? path : null;
}
async function checkRevocation(path, crls, policy, now) {
  if (policy === "none") return "ok";
  for (let i = 0; i + 1 < path.length; i++) {
    const cert = path[i];
    const issuer = path[i + 1];
    let current = false;
    for (const crl of crls) {
      if (!equalBytes(crl.issuer, issuer.subject)) continue;
      if (crl.hasUnprocessedCritical) continue;
      if (!sameAlgorithm(crl.signatureAlgorithm, crl.tbsSignatureAlgorithm)) continue;
      const ku = keyUsage(issuer);
      if (ku && !ku.has(6)) continue;
      if (!await verifySignedBy(crl.tbs, crl.signatureAlgorithm, crl.signature, issuer)) continue;
      if (!instantLE(crl.thisUpdate.instant, now)) continue;
      if (!crl.nextUpdate || !instantLT(now, crl.nextUpdate.instant)) continue;
      if (crl.revoked.some((r) => equalBytes(r.serial, cert.serial))) {
        fail("timestamp.cert_revoked", "\xA76.8, RFC 5280", "Certificate is revoked by a current CRL", { observed: renderName(cert.subject) });
      }
      current = true;
    }
    if (!current && policy === "require_current_crl") return "unavailable";
  }
  return "ok";
}
async function verifyProof(der, signatureBytes, ctx) {
  const token = parseResponse(der, ctx.maxCerts);
  const info = token.tstInfo;
  if (info.imprintAlgorithm.oid !== OID.sha256)
    fail("timestamp.imprint_algorithm", "\xA76.8", "messageImprint must use SHA-256", { observed: info.imprintAlgorithm.oid });
  if (info.imprintAlgorithm.params && !(isUniversal(info.imprintAlgorithm.params, UNIVERSAL.NULL) && info.imprintAlgorithm.params.content.length === 0)) {
    fail("timestamp.imprint_algorithm", "\xA76.8", "Unexpected SHA-256 parameters");
  }
  if (!equalBytes(info.imprint, sha2562(signatureBytes)))
    fail("timestamp.imprint_mismatch", "\xA76.8", "messageImprint does not match the SHA-256 of the signature bytes");
  const si = token.signerInfo;
  let i = 0;
  const siVersion = smallInt(si[i++], "SignerInfo.version");
  const sid = si[i++];
  const digestAlg = algorithmId(si[i++]);
  const digestHash = hashNameOf(digestAlg.oid);
  if (!digestHash) fail("timestamp.digest_algorithm", REQ4, "Unsupported or weak CMS digest algorithm", { observed: digestAlg.oid });
  const signedAttrsT = si[i];
  if (!isContext(signedAttrsT, 0)) fail("timestamp.signed_attrs", REQ4, "SignerInfo must contain signed attributes");
  i++;
  const sigAlg = algorithmId(si[i++]);
  const signature = octetString(si[i++], "signature");
  if (isContext(si[i], 1)) i++;
  if (i !== si.length) fail("timestamp.structure", REQ4, "Unexpected SignerInfo field");
  const attrs = /* @__PURE__ */ new Map();
  for (const a of children(signedAttrsT)) {
    const [typeT, valuesT] = sequence(a, "Attribute");
    const type = oid(typeT);
    if (attrs.has(type)) fail("timestamp.signed_attrs", "RFC 5652", "Duplicate signed attribute", { observed: type });
    attrs.set(type, setOf(valuesT, "AttributeValues"));
  }
  const single = (type, what) => {
    const v = attrs.get(type);
    if (v?.length !== 1 || !v[0]) fail("timestamp.signed_attrs", REQ4, `Signed attribute ${what} must be present with one value`);
    return v[0];
  };
  if (oid(single(TSP.contentType, "content-type")) !== TSP.tstInfo)
    fail("timestamp.signed_attrs", REQ4, "content-type attribute must be id-ct-TSTInfo");
  if (!equalBytes(octetString(single(TSP.messageDigest, "message-digest")), digest(digestHash, token.tstInfoDer))) {
    fail("timestamp.message_digest", REQ4, "message-digest does not match the TSTInfo");
  }
  const pool = [...token.certificates, ...ctx.intermediates];
  let signer;
  if (isUniversal(sid, UNIVERSAL.SEQUENCE)) {
    if (siVersion !== 1) fail("timestamp.structure", "RFC 5652", "issuerAndSerialNumber requires SignerInfo version 1");
    const [issuerT, serialT] = sequence(sid, "IssuerAndSerialNumber");
    const serial = integerBytes(serialT);
    signer = pool.find((c) => equalBytes(c.issuer, issuerT.bytes) && equalBytes(c.serial, serial));
  } else if (isContext(sid, 0) && !sid.constructed) {
    if (siVersion !== 3) fail("timestamp.structure", "RFC 5652", "subjectKeyIdentifier requires SignerInfo version 3");
    signer = pool.find((c) => {
      const ski = subjectKeyIdentifier(c);
      return ski !== void 0 && equalBytes(ski, sid.content);
    });
  } else {
    fail("timestamp.structure", "RFC 5652", "Malformed SignerIdentifier");
  }
  if (!signer) fail("timestamp.signer_certificate", REQ4, "Signer certificate not found in the token or supplied intermediates");
  const essV2 = attrs.get(TSP.signingCertificateV2);
  const essV1 = attrs.get(TSP.signingCertificate);
  if (!essV2 && !essV1) fail("timestamp.ess", REQ4, "SigningCertificate or SigningCertificateV2 attribute is required");
  for (const [values, v2] of [
    [essV2, true],
    [essV1, false]
  ]) {
    if (!values) continue;
    if (values.length !== 1 || !values[0]) fail("timestamp.ess", REQ4, "ESS attribute must have one value");
    const ref = parseEss(values[0], v2);
    const actual = ref.hashKind === "SHA-1" ? sha12(signer.der) : digest(ref.hashKind, signer.der);
    if (!equalBytes(ref.hash, actual))
      fail("timestamp.ess_mismatch", REQ4, "ESS certificate hash does not identify the signing certificate");
    if (ref.issuerSerial && !(equalBytes(ref.issuerSerial.issuer, signer.issuer) && equalBytes(ref.issuerSerial.serial, signer.serial))) {
      fail("timestamp.ess_mismatch", REQ4, "ESS issuerSerial does not identify the signing certificate");
    }
  }
  const signedData = new Uint8Array(signedAttrsT.bytes);
  signedData[0] = 49;
  if (!await verifySignature(signer.spki, signer.publicKeyAlgorithm, sigAlg, signedData, signature, digestHash)) {
    fail("timestamp.signature", REQ4, "CMS signature does not verify");
  }
  const eku = extKeyUsage(signer);
  if (!eku?.critical || eku.purposes.length !== 1 || eku.purposes[0] !== OID.timeStamping) {
    fail("timestamp.tsa_eku", "RFC 3161 \xA72.3", "TSA certificate must have a critical extKeyUsage containing only id-kp-timeStamping");
  }
  const ku = keyUsage(signer);
  if (ku && !ku.has(0) && !ku.has(1)) fail("timestamp.tsa_key_usage", "RFC 5280", "TSA key usage does not permit signatures");
  checkCriticalExtensions(signer);
  checkValidityAt(signer, info.genTime.instant, "TSA (at genTime)");
  const tsa = {
    subject: renderName(signer.subject),
    certificateSha256: toHex(sha2562(signer.der)),
    ...info.tsaName !== void 0 ? { name: info.tsaName } : {}
  };
  const base = {
    genTime: info.genTime.text,
    ...info.accuracySeconds !== void 0 ? { accuracySeconds: info.accuracySeconds } : {},
    tsa,
    serialNumber: toHex(info.serial),
    policy: info.policy
  };
  const path = ctx.anchors.length === 0 ? null : await buildChain(signer, pool, ctx.anchors, ctx.maxChain);
  if (!path) return { result: "untrusted", tsa, serialNumber: base.serialNumber, policy: base.policy };
  for (let k = 0; k < path.length; k++) {
    const cert = path[k];
    checkValidityAt(cert, ctx.now, k === 0 ? "TSA" : "Issuer");
    checkCriticalExtensions(cert);
    if (k > 0) {
      const bc = basicConstraints(cert);
      if (!bc?.ca) fail("timestamp.ca", "RFC 5280", "Issuer certificate is not a CA");
      if (bc.pathLen !== void 0 && bc.pathLen < k - 1) fail("timestamp.path_length", "RFC 5280", "Path length constraint exceeded");
      const cku = keyUsage(cert);
      if (cku && !cku.has(5)) fail("timestamp.ca", "RFC 5280", "Issuer key usage does not permit certificate signing");
    }
  }
  const revocation = await checkRevocation(path, ctx.crls, ctx.policy, ctx.now);
  if (revocation === "unavailable") {
    return {
      result: "incomplete",
      ...base,
      issue: {
        code: "timestamp.revocation_unavailable",
        outcome: "incomplete",
        requirement: "\xA76.8",
        message: "No current CRL is available for a certificate in the chain"
      }
    };
  }
  return { result: "verified", ...base };
}
async function verifyTimestampFile(file, signatureBytes, options) {
  const budget = resolveBudget(options.budget);
  const parseAll = (list, label, parse) => {
    const out = [];
    for (const item of list ?? []) for (const der of toDerList(item, label)) out.push(parse(der));
    return out;
  };
  const ctx = {
    anchors: parseAll(options.trustAnchors, "CERTIFICATE", parseCertificate),
    intermediates: parseAll(options.intermediates, "CERTIFICATE", parseCertificate),
    crls: parseAll(options.crls, "X509 CRL", parseCrl),
    now: instantFromDate(options.verificationTime ?? /* @__PURE__ */ new Date()),
    policy: options.revocationPolicy ?? "require_current_crl",
    maxChain: options.maxChainLength ?? 6,
    maxCerts: budget.maxCertificates
  };
  const proofs = [];
  let pos = 0;
  const limit = Math.min(file.length, budget.maxTimestampBytes);
  while (pos < file.length) {
    if (pos >= limit || proofs.length >= budget.maxTimestampProofs) break;
    const end = frameDer(file, pos);
    if (end === null) break;
    const value = file.subarray(pos, end);
    let proof;
    try {
      proof = { offset: pos, bytes: end - pos, ...await verifyProof(value, signatureBytes, ctx) };
    } catch (error) {
      const issue = toIssue(error);
      proof = {
        offset: pos,
        bytes: end - pos,
        result: error instanceof SciError && issue.outcome === "incomplete" ? "incomplete" : "invalid",
        issue
      };
    }
    proofs.push(proof);
    pos = end;
  }
  const framing = pos === file.length && file.length > 0 ? "complete" : "malformed";
  const results = proofs.map((p) => p.result);
  let outcome;
  if (framing === "complete" && results.every((r) => r === "verified")) outcome = "valid";
  else if (results.includes("verified")) outcome = "partial";
  else if (framing === "complete" && results.length > 0 && results.every((r) => r === "untrusted")) outcome = "untrusted";
  else if (results.includes("incomplete") || pos < file.length && (pos >= limit || proofs.length >= budget.maxTimestampProofs))
    outcome = "incomplete";
  else outcome = "invalid";
  return { outcome, framing, proofs, stopOffset: pos };
}
function frameTimestampFile(file) {
  let pos = 0;
  let values = 0;
  for (; ; ) {
    const end = frameDer(file, pos);
    if (end === null) break;
    values++;
    pos = end;
  }
  return { values, stopOffset: pos, framing: pos === file.length && file.length > 0 ? "complete" : "malformed" };
}
function earliestVerifiedTime(result) {
  let best;
  for (const p of result.proofs) if (p.result === "verified" && p.genTime && (!best || p.genTime < best)) best = p.genTime;
  return best;
}
async function verifyPublicationTimestamps(manifestBytes, signature, file, options) {
  const manifest = verifyManifest(manifestBytes, signature, { expectedId: options.expectedId, budget: options.budget });
  return { ...await verifyTimestampFile(file, signature, options), publicationId: manifest.id };
}
async function verifyRevocationTimestamps(record, signature, file, options) {
  const rev = verifyRevocation(record, signature, {
    ...options.expectedPublicKeyX !== void 0 ? { expectedPublicKeyX: options.expectedPublicKeyX } : {},
    ...options.budget !== void 0 ? { budget: options.budget } : {}
  });
  return { ...await verifyTimestampFile(file, signature, options), publicKeyX: rev.publicKey.x };
}

// src/lookups.ts
function interpretTimestampLookup(status, body) {
  if (status === 404) return { proofsRetained: false, timestampExistence: "unknown", proofs: 0, readersMustVerify: true };
  if (status !== 200) incomplete("lookup.status", "\xA78.1.3", "Timestamp lookup did not succeed", { observed: status });
  const framed = frameTimestampFile(body);
  return { proofsRetained: framed.values > 0, timestampExistence: "proofs_returned", proofs: framed.values, readersMustVerify: true, body };
}
function interpretRevocationLookup(status, body) {
  if (status === 404) return { status: "unknown" };
  if (status !== 200) incomplete("lookup.status", "\xA78.1.2", "Revocation lookup did not succeed", { observed: status });
  return { status: "found", body };
}

// src/policy.ts
var EMPTY_INDEX_STATE = Object.freeze({
  revokedKeys: /* @__PURE__ */ new Set(),
  catalog: /* @__PURE__ */ new Map(),
  registrations: /* @__PURE__ */ new Map(),
  timestamps: /* @__PURE__ */ new Set(),
  associations: /* @__PURE__ */ new Set()
});
function decideAdmission(state, id, keyX) {
  if (state.catalog.has(id)) return { decision: "accept", existing: true };
  if (state.revokedKeys.has(keyX)) return { decision: "reject", reason: "revoked_key" };
  return { decision: "accept", existing: false };
}
function keyStatus(state, keyX) {
  return state.revokedKeys.has(keyX) ? "revoked" : "unknown";
}
function timestampStatus(state, id) {
  return state.timestamps.has(id) ? "verified" : "unknown";
}
function isAssociationVerified(state, keyX, account) {
  return !state.revokedKeys.has(keyX) && state.associations.has(`${keyX}|${account.type}|${account.id}`);
}
function locationCount(state) {
  let n = 0;
  for (const s of state.registrations.values()) n += s.size;
  return n;
}
function applyIndexEvent(state, event) {
  switch (event.type) {
    case "revocation_verified":
      return { state: { ...state, revokedKeys: /* @__PURE__ */ new Set([...state.revokedKeys, event.keyX]) } };
    case "revocation_lookup_not_found":
    case "revocation_source_removed":
    case "timestamp_unavailable":
    case "timestamp_lookup_not_found":
    case "association_hint":
      return { state };
    case "admission_requested": {
      const admission = decideAdmission(state, event.id, event.keyX);
      if (admission.decision === "accept" && !admission.existing) {
        const catalog = new Map(state.catalog);
        catalog.set(event.id, { id: event.id, keyX: event.keyX });
        return { state: { ...state, catalog }, admission };
      }
      return { state, admission };
    }
    case "timestamp_verified":
      return { state: { ...state, timestamps: /* @__PURE__ */ new Set([...state.timestamps, event.id]) } };
    case "location_registered": {
      const registrations = new Map(state.registrations);
      registrations.set(event.id, /* @__PURE__ */ new Set([...state.registrations.get(event.id) ?? [], event.descriptor]));
      return { state: { ...state, registrations } };
    }
    case "association_verified":
      return {
        state: { ...state, associations: /* @__PURE__ */ new Set([...state.associations, `${event.keyX}|${event.account.type}|${event.account.id}`]) }
      };
  }
}

// src/retrieval.ts
function getFetch(opts) {
  const f = opts.fetch ?? globalThis.fetch?.bind(globalThis);
  if (!f) throw new Error("No fetch implementation available");
  return f;
}
async function readLimited(res, maxBytes) {
  if (!res.body) {
    const buf2 = new Uint8Array(await res.arrayBuffer());
    if (buf2.length > maxBytes) incomplete("budget.response_bytes", "\xA76", "Response exceeds the local size budget");
    return buf2;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => void 0);
      incomplete("budget.response_bytes", "\xA76", "Response exceeds the local size budget");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
async function fetchBytes(url, opts, maxBytes, init = {}) {
  if (!isAbsoluteHttpUrl(url)) fail("retrieval.url", "\xA78", "URL must be an absolute HTTP(S) URL", { observed: url });
  let res;
  try {
    res = await getFetch(opts)(url, { ...init, ...opts.signal ? { signal: opts.signal } : {} });
  } catch (error) {
    if (error instanceof SciError) throw error;
    return incomplete("transport.fetch_failed", "\xA76", `Request failed: ${error instanceof Error ? error.message : String(error)}`, {
      path: url
    });
  }
  if (res.status !== 200 && res.status !== 206) {
    await res.body?.cancel().catch(() => void 0);
    return { status: res.status, headers: res.headers, body: new Uint8Array(0) };
  }
  try {
    return { status: res.status, headers: res.headers, body: await readLimited(res, maxBytes) };
  } catch (error) {
    if (error instanceof SciError) throw error;
    return incomplete("transport.read_failed", "\xA76", "Failed to read response body", { path: url });
  }
}
function requireOk(f, url) {
  if (f.status !== 200) incomplete("transport.status", "\xA76", `Unexpected HTTP status ${f.status}`, { path: url, observed: f.status });
  return f.body;
}
async function fetchArchiveDescriptor(url, opts = {}) {
  const b = resolveBudget(opts.budget);
  return parseArchiveDescriptor(requireOk(await fetchBytes(url, opts, b.maxJsonBytes), url), b);
}
async function fetchIndexDescriptor(url, opts = {}) {
  const b = resolveBudget(opts.budget);
  return parseIndexDescriptor(requireOk(await fetchBytes(url, opts, b.maxJsonBytes), url), b);
}
async function lookupPublicationSources(index, id, opts = {}) {
  const digest2 = parsePublicationRef(id);
  if (!digest2) fail("retrieval.id", "\xA78.1.1", "Malformed publication ID", { observed: id });
  const url = routes.publicationLookup(index, digest2);
  const b = resolveBudget(opts.budget);
  const f = await fetchBytes(url, opts, b.maxJsonBytes);
  return interpretPublicationLookup(f.status, f.body, b).sources;
}
async function fetchRevocation(index, x, opts = {}) {
  const b = resolveBudget(opts.budget);
  const recUrl = routes.revocationLookup(index, x, "revocation.json");
  const rec = await fetchBytes(recUrl, opts, b.maxJsonBytes);
  const recResult = interpretRevocationLookup(rec.status, rec.body);
  if (recResult.status === "unknown") return null;
  const sigUrl = routes.revocationLookup(index, x, "revocation.json.sig");
  const sig = await fetchBytes(sigUrl, opts, 64);
  const sigResult = interpretRevocationLookup(sig.status, sig.body);
  if (sigResult.status === "unknown")
    incomplete("revocation.signature_missing", "\xA78.1.2", "Revocation signature not available", { path: sigUrl });
  const revocation = verifyRevocation(rec.body, sig.body, { expectedPublicKeyX: x, budget: b });
  return { revocation, record: rec.body, signature: sig.body };
}
async function fetchPublicationTimestamps(index, id, opts = {}) {
  const digest2 = parsePublicationRef(id);
  if (!digest2) fail("retrieval.id", "\xA78.1.3", "Malformed publication ID", { observed: id });
  const b = resolveBudget(opts.budget);
  const f = await fetchBytes(routes.timestampLookup(index, digest2), opts, b.maxTimestampBytes);
  const r = interpretTimestampLookup(f.status, f.body);
  return r.body ?? null;
}
async function checkKeyAssociation(account, x, opts = {}) {
  const b = resolveBudget(opts.budget);
  const init = { redirect: opts.claimRedirect ?? "manual" };
  let lastIssue;
  for (const loc of claimLocations(account, x)) {
    const json = await fetchBytes(loc.json, opts, b.maxJsonBytes, init);
    if (json.status !== 200) {
      lastIssue = toIssue(
        new SciError({
          code: "claim.not_found",
          outcome: "incomplete",
          requirement: "\xA76.6",
          message: `Claim not available (HTTP ${json.status})`,
          path: loc.json
        })
      );
      continue;
    }
    const sig = await fetchBytes(loc.sig, opts, 64, init);
    if (sig.status !== 200) {
      lastIssue = toIssue(
        new SciError({
          code: "claim.not_found",
          outcome: "incomplete",
          requirement: "\xA76.6",
          message: `Claim signature not available (HTTP ${sig.status})`,
          path: loc.sig
        })
      );
      continue;
    }
    return verifyClaim(json.body, sig.body, {
      expectedPublicKeyX: x,
      requestedAccount: account,
      now: opts.now ?? /* @__PURE__ */ new Date(),
      knownRevocation: opts.knownRevocation ?? false,
      retrievedFromAccountLocation: true,
      budget: b
    });
  }
  throw new SciError(lastIssue ?? { code: "claim.not_found", outcome: "incomplete", requirement: "\xA76.6", message: "Claim not available" });
}
function parseContentRange(v) {
  if (!v) return null;
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(v.trim());
  if (!m) return null;
  const [start, end, total] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!Number.isSafeInteger(total) || start > end || end >= total) return null;
  return { start, end, total };
}
async function httpRangeSource(url, opts = {}) {
  const b = resolveBudget(opts.budget);
  const expectedSize = opts.expectedSize;
  if (expectedSize !== void 0) {
    if (!Number.isSafeInteger(expectedSize) || expectedSize < 0) throw new RangeError("Invalid expected ZIP size");
    if (expectedSize > b.maxTotalBytes) incomplete("budget.total_bytes", "\xA76", "Bundle exceeds the local verification budget");
  }
  const sizeMismatch = () => fail("zip.size_formula", "\xA72.1", "ZIP size differs from the signed manifest");
  const checkSize = (size) => {
    if (expectedSize !== void 0 && size !== expectedSize) sizeMismatch();
  };
  const initialBytes = async (maxBytes, init = {}) => {
    try {
      return await fetchBytes(url, opts, expectedSize ?? maxBytes, init);
    } catch (error) {
      if (expectedSize !== void 0 && error instanceof SciError && error.issue.code === "budget.response_bytes") sizeMismatch();
      throw error;
    }
  };
  const probe = await initialBytes(Math.max(22, b.maxTotalBytes), { headers: { Range: "bytes=0-0" } });
  const cr = probe.status === 206 ? parseContentRange(probe.headers.get("content-range")) : null;
  if (probe.status === 200 || probe.status === 206 && !cr) {
    let full = probe.body;
    if (probe.status === 206) full = requireOk(await initialBytes(b.maxTotalBytes), url);
    checkSize(full.length);
    return {
      size: full.length,
      read(offset, length) {
        if (offset < 0 || length < 0 || offset > full.length - length) return Promise.reject(new RangeError("read out of bounds"));
        return Promise.resolve(full.subarray(offset, offset + length));
      }
    };
  }
  if (probe.status !== 206 || !cr) incomplete("transport.status", "\xA76", `Unexpected HTTP status ${probe.status}`, { path: url });
  const total = cr.total;
  checkSize(total);
  if (total > b.maxTotalBytes) incomplete("budget.total_bytes", "\xA76", "Bundle exceeds the local verification budget", { observed: total });
  const cached = probe.body;
  if (cached.length !== cr.end - cr.start + 1) incomplete("transport.range", "\xA78.2", "Range response length mismatch", { path: url });
  return {
    size: total,
    async read(offset, length) {
      if (offset < 0 || length < 0 || offset > total - length) throw new RangeError("read out of bounds");
      if (length === 0) return new Uint8Array(0);
      if (offset >= cr.start && offset + length - 1 <= cr.end) return cached.subarray(offset - cr.start, offset - cr.start + length);
      const r = await fetchBytes(url, opts, length, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
      const rr = parseContentRange(r.headers.get("content-range"));
      if (r.status !== 206 || !rr || rr.start !== offset || rr.end !== offset + length - 1 || rr.total !== total || r.body.length !== length) {
        incomplete("transport.range", "\xA78.2", "Range response does not match the request", { path: url, observed: r.status });
      }
      return r.body;
    }
  };
}
var Remote = class {
  id;
  digest;
  manifest;
  signature;
  descriptorUrl;
  descriptor;
  route;
  attempts;
  #opts;
  #zip;
  constructor(init) {
    this.manifest = init.manifest;
    this.id = init.manifest.id;
    this.digest = init.manifest.digest;
    this.signature = init.signature;
    this.descriptorUrl = init.descriptorUrl;
    this.descriptor = init.descriptor;
    this.route = init.route;
    this.attempts = init.attempts;
    this.#opts = init.opts;
    if (init.zip) this.#zip = Promise.resolve(init.zip);
  }
  #openZip() {
    if (!this.#zip) {
      const url = routes.bundle(this.descriptor, this.digest);
      if (!url)
        return Promise.reject(
          new SciError({ code: "retrieval.no_route", outcome: "incomplete", requirement: "\xA78.2", message: "No bundle_url route" })
        );
      this.#zip = (async () => {
        const expectedSize = zipSizeOf(this.manifest.bytes.length, this.signature.length, this.manifest.files);
        const b = resolveBudget(this.#opts.budget);
        if (expectedSize > b.maxTotalBytes) incomplete("budget.total_bytes", "\xA76", "Bundle exceeds the local verification budget");
        const source = await httpRangeSource(url, { ...this.#opts, expectedSize });
        if (source.size !== expectedSize) fail("zip.size_formula", "\xA72.1", "ZIP size differs from the signed manifest");
        const dir = await readZipDirectory(source, resolveBudget(this.#opts.budget).maxEntries);
        return { source, dir };
      })();
      this.#zip.catch(() => {
        this.#zip = void 0;
      });
    }
    return this.#zip;
  }
  async readFile(path) {
    const entry = this.manifest.files.get(path);
    if (!entry) fail("file.not_listed", "\xA76.2", "Requested path is not listed in the manifest", { path });
    const max = entry.bytes;
    const tried = [];
    const attempt = async (get) => {
      try {
        const data = await get();
        if (data === null) return null;
        verifyFileBytes(this.manifest, path, data);
        return data;
      } catch (error) {
        tried.push(toIssue(error));
        return null;
      }
    };
    const fromUrl = async (url) => {
      if (!url) return null;
      const f = await fetchBytes(url, this.#opts, max);
      return f.status === 200 ? f.body : null;
    };
    const viaEntry = await attempt(() => fromUrl(routes.entry(this.descriptor, this.digest, path)));
    if (viaEntry) return viaEntry;
    const viaBlob = await attempt(() => fromUrl(routes.blob(this.descriptor, entry.sha256)));
    if (viaBlob) return viaBlob;
    if (this.descriptor.bundle_url !== void 0) {
      const viaZip = await attempt(async () => {
        const { source, dir } = await this.#openZip();
        const e = dir.entries.find((x) => x.name === path);
        if (!e) fail("bundle.missing_file", "\xA76.2", "ZIP has no entry for the requested path", { path });
        if (e.size !== max) fail("file.size_mismatch", "\xA76.2", "ZIP entry size differs from the manifest", { path });
        const [data] = await readZipEntriesSpan(source, [e]);
        return data ?? null;
      });
      if (viaZip) return viaZip;
    }
    throw new SciError({
      code: "retrieval.file_unavailable",
      outcome: "incomplete",
      requirement: "\xA76.2",
      message: `No route returned verified bytes for ${path}${tried.length ? `: ${tried.map((t) => t.code).join(", ")}` : ""}`,
      path
    });
  }
  async readMetadata() {
    const b = resolveBudget(this.#opts.budget);
    const metadataBytes = await this.readFile("sci.json");
    const metadata = parseMetadata(metadataBytes, this.manifest.files, b);
    const readme = checkTextFile(await this.readFile("README.md"), "README.md");
    if (this.manifest.files.has("LICENSE")) {
      return { metadata, metadataBytes, readme, license: checkTextFile(await this.readFile("LICENSE"), "LICENSE") };
    }
    return { metadata, metadataBytes, readme };
  }
  async verifyComplete(options = {}) {
    const budget = this.#opts.budget;
    if (this.descriptor.bundle_url !== void 0) {
      const b = resolveBudget(budget);
      const expectedSize = zipSizeOf(this.manifest.bytes.length, this.signature.length, this.manifest.files);
      if (expectedSize > b.maxTotalBytes) incomplete("budget.total_bytes", "\xA76", "Bundle exceeds the local verification budget");
      const { source } = await this.#openZip();
      if (source.size !== expectedSize) fail("zip.size_formula", "\xA72.1", "ZIP size differs from the signed manifest");
      return verifyZipBundle(verificationSource(source), { expectedId: this.id, budget, retain: options.retain });
    }
    const files = /* @__PURE__ */ new Map([
      ["manifest.json", this.manifest.bytes],
      ["manifest.json.sig", this.signature]
    ]);
    for (const path of this.manifest.files.keys()) files.set(path, await this.readFile(path));
    return verifyLooseBundle(files, { expectedId: this.id, budget, retain: options.retain ?? (() => true) });
  }
  async fetchTimestampSidecar() {
    const url = routes.entry(this.descriptor, this.digest, "manifest.json.sig.tsr");
    if (!url) return null;
    const f = await fetchBytes(url, this.#opts, resolveBudget(this.#opts.budget).maxTimestampBytes);
    return f.status === 200 ? f.body : null;
  }
};
async function openPublication(descriptorUrls, expectedId, opts = {}) {
  const digest2 = parsePublicationRef(expectedId);
  if (!digest2) fail("retrieval.id", "\xA78.1.1", "Malformed publication ID", { observed: expectedId });
  const b = resolveBudget(opts.budget);
  const attempts = [];
  const record = (descriptor, route, error) => {
    const issue = toIssue(error);
    attempts.push({ descriptor, ...route ? { route } : {}, outcome: issue.outcome, issue });
  };
  for (const url of descriptorUrls) {
    let descriptor;
    try {
      descriptor = await fetchArchiveDescriptor(url, opts);
    } catch (error) {
      record(url, void 0, error);
      continue;
    }
    const entryManifest = routes.entry(descriptor, digest2, "manifest.json");
    const entrySig = routes.entry(descriptor, digest2, "manifest.json.sig");
    if (entryManifest && entrySig) {
      try {
        const m = requireOk(await fetchBytes(entryManifest, opts, b.maxManifestBytes), entryManifest);
        const s = requireOk(await fetchBytes(entrySig, opts, 64), entrySig);
        return new Remote({
          manifest: verifyManifestFor(m, s, digest2, b),
          signature: s,
          descriptorUrl: url,
          descriptor,
          route: "entry",
          attempts,
          opts
        });
      } catch (error) {
        if (isDefinitive(error)) throw error;
        record(url, "entry", error);
      }
    }
    const bundleUrl = routes.bundle(descriptor, digest2);
    if (bundleUrl) {
      try {
        const source = await httpRangeSource(bundleUrl, opts);
        const dir = await readZipDirectory(source, b.maxEntries);
        const [me, se] = dir.entries;
        if (me?.name !== "manifest.json" || se?.name !== "manifest.json.sig")
          fail("zip.first_entries", "\xA72.2", "First entries must be manifest.json then manifest.json.sig");
        if (me.size > b.maxManifestBytes) incomplete("budget.manifest_bytes", "\xA76", "manifest.json exceeds the local size budget");
        const [m, s] = await readZipEntriesSpan(source, [me, se]);
        if (!m || !s) fail("zip.first_entries", "\xA72.2", "Missing manifest entries");
        return new Remote({
          manifest: verifyManifestFor(m, s, digest2, b),
          signature: s,
          descriptorUrl: url,
          descriptor,
          route: "bundle",
          attempts,
          opts,
          zip: { source, dir }
        });
      } catch (error) {
        if (isDefinitive(error)) throw error;
        record(url, "bundle", error);
      }
    }
  }
  throw new SciError({
    code: "retrieval.no_verified_source",
    outcome: "incomplete",
    requirement: "\xA76, \xA78",
    message: `No source provided a verifiable manifest (${attempts.length} attempts${attempts.length ? `: ${attempts.map((a) => a.issue.code).join(", ")}` : ""})`
  });
}
var DefinitiveError = class extends SciError {
};
function isDefinitive(error) {
  return error instanceof DefinitiveError;
}
function verifyManifestFor(m, s, digest2, budget) {
  try {
    return verifyManifest(m, s, { expectedId: digest2, budget });
  } catch (error) {
    const issue = toIssue(error);
    if (issue.outcome !== "incomplete" && sha256Hex(m) === digest2 && !issue.code.startsWith("signature.")) throw new DefinitiveError(issue);
    throw error;
  }
}
function tryOpenPublication(descriptorUrls, expectedId, opts) {
  return captureAsync(() => openPublication(descriptorUrls, expectedId, opts));
}

// src/index.ts
var PROTOCOL_VERSION = "0.1";
export {
  APPROVED_LICENSE_SHA256,
  BASELINE_LICENSE_SHA256,
  BASELINE_LIMITS,
  CITATION_RELATIONS,
  DEFAULT_BUDGET,
  DISPLAY_LIMITS,
  EMPTY_INDEX_STATE,
  JsonNumber,
  PROTOCOL_VERSION,
  PngStructure,
  SCHEMAS,
  SciError,
  applyIndexEvent,
  base64UrlDecodeStrict,
  base64UrlEncode,
  blobSource,
  buildCanonicalZip,
  bytesSource,
  canonicalZipChunks,
  canonicalZipEntries,
  capture,
  captureAsync,
  checkAccountMethod,
  checkFields,
  checkKeyAssociation,
  checkLooseBundle,
  checkManifestPaths,
  checkPathSyntax,
  checkRecordSchema,
  checkText,
  checkTextFile,
  checkZipBundle,
  checkZipInventory,
  citationTargetKey,
  claimLocations,
  codePointLength,
  crc32,
  createSha256,
  decideAdmission,
  decodeALabel,
  decodePublicKeyX,
  descriptorLocations,
  digestToId,
  doiKey,
  earliestVerifiedTime,
  equalBytes,
  evaluateBaseline,
  expandTemplate,
  fetchArchiveDescriptor,
  fetchIndexDescriptor,
  fetchPublicationTimestamps,
  fetchRevocation,
  formatUtc,
  frameTimestampFile,
  fromHex,
  httpRangeSource,
  interpretPublicationLookup,
  interpretRevocationLookup,
  interpretTimestampLookup,
  isAbsoluteHttpUrl,
  isArray,
  isAssociationVerified,
  isCanonicalPublicKeyX,
  isDigest,
  isDisplayCandidate,
  isHttpUri,
  isJsonContentType,
  isObject,
  isPublicationId,
  isUnicodeAssignable,
  isValidClaimDomain,
  isValidManifestPath,
  keyStatus,
  locateZipEntry,
  locationCount,
  lookupPublicationSources,
  openPublication,
  parseAccount,
  parseArchiveDescriptor,
  parseCitationTarget,
  parseClaim,
  parseDoiUri,
  parseIndexDescriptor,
  parseJsonBytes,
  parseJsonText,
  parseManifest,
  parseMetadata,
  parsePublicJwk,
  parsePublicationRef,
  parseRfc3339,
  parseSubmissionRequest,
  parseTemplate,
  publicJwkFromSeed,
  publicationIdOf,
  punycodeDecode,
  punycodeEncode,
  readAll,
  readZipDirectory,
  readZipEntriesSpan,
  readZipEntry,
  resolveBudget,
  routes,
  sha2562 as sha256,
  sha256Hex,
  signEd25519,
  streamZipEntry,
  timestampStatus,
  toHex,
  toIssue,
  toPlain,
  tryOpenPublication,
  unwrap,
  utf8DecodeStrict,
  validateArchiveDescriptor,
  validateIndexDescriptor,
  validateMetadata,
  validateSubmissionRequest,
  validateSubmissionResponse,
  verifyClaim,
  verifyEd25519,
  verifyFileBytes,
  verifyLooseBundle,
  verifyManifest,
  verifyManifestScope,
  verifyPublicationTimestamps,
  verifyRevocation,
  verifyRevocationTimestamps,
  verifyTimestampFile,
  verifyZipBundle,
  zipSizeOf
};
//# sourceMappingURL=sci.bundle.js.map
