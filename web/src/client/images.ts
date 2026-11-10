/** Inline image checks on verified bytes: PNG/JPEG signatures and decoded-size limits. */

/** Identify PNG or JPEG bytes by signature; null for anything else. */
export function sniffImage(bytes: Uint8Array): 'image/png' | 'image/jpeg' | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return null;
}

/** Decoded-image limit: maximum pixel count rendered inline. */
export const MAX_IMAGE_PIXELS = 40_000_000;

/** Pixel dimensions from a PNG IHDR or JPEG SOF header, or null if not found. */
export function imageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const type = sniffImage(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === 'image/png') {
    if (bytes.length < 24) return null;
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (type === 'image/jpeg') {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return null;
      const marker = bytes[i + 1] ?? 0;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const length = view.getUint16(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: view.getUint16(i + 7), height: view.getUint16(i + 5) };
      }
      if (length < 2) return null;
      i += 2 + length;
    }
  }
  return null;
}

/** True if verified bytes may be rendered inline as an image. */
export function renderableImage(bytes: Uint8Array): 'image/png' | 'image/jpeg' | null {
  const type = sniffImage(bytes);
  if (!type) return null;
  const dims = imageDimensions(bytes);
  if (!dims || dims.width === 0 || dims.height === 0 || dims.width * dims.height > MAX_IMAGE_PIXELS) return null;
  return type;
}

/** Set a display-width cap for an already validated figure, without changing its bytes.
 * Capture density once: subsequent browser zoom must still enlarge the figure.
 */
export function sizeFigure(img: HTMLImageElement, bytes: Uint8Array): void {
  const dimensions = imageDimensions(bytes);
  if (!dimensions) return;
  // Beyond 2x, keep labels legible instead of shrinking further on dense phones.
  const density = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const setWidth = (width: number): void => img.style.setProperty('--figure-width', `${width / density}px`);
  setWidth(dimensions.width);
  img.addEventListener(
    'load',
    () => {
      // Decoded dimensions account for JPEG orientation, unlike the stored header.
      if (img.naturalWidth > 0) setWidth(img.naturalWidth);
    },
    { once: true },
  );
}
