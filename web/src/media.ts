/** Inspect image dimensions before browser decode; verified bytes can still exhaust memory. */
export function imageType(raw: Uint8Array): string | null {
  if (raw.length > 16 * 1024 * 1024) return null;
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const fits = (w: number, h: number) =>
    w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 16000000;
  if (
    raw.length >= 24 &&
    raw[0] === 137 &&
    raw[1] === 80 &&
    raw[2] === 78 &&
    raw[3] === 71 &&
    raw[4] === 13 &&
    raw[5] === 10 &&
    raw[6] === 26 &&
    raw[7] === 10 &&
    v.getUint32(12) === 0x49484452
  )
    return fits(v.getUint32(16), v.getUint32(20)) ? "image/png" : null;
  if (raw.length < 4 || raw[0] !== 255 || raw[1] !== 216) return null;
  let p = 2;
  while (p + 4 <= raw.length) {
    if (raw[p++] !== 255) return null;
    while (raw[p] === 255) p++;
    const marker = raw[p++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (p + 2 > raw.length) return null;
    const n = v.getUint16(p);
    if (n < 2 || p + n > raw.length) return null;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (n < 8) return null;
      return fits(v.getUint16(p + 5), v.getUint16(p + 3)) ? "image/jpeg" : null;
    }
    p += n;
  }
  return null;
}
