/** PDF points per horizontal pixel. Untagged PNGs use the CSS size of a pixel. */
export function pngPointScale(png: DataView): number {
	for (let offset = 8; offset + 12 <= png.byteLength; ) {
		const length = png.getUint32(offset);
		const type = png.getUint32(offset + 4);
		if (length > png.byteLength - offset - 12 || type === 0x49444154) break; // IDAT
		if (
			type === 0x70485973 &&
			length === 9 &&
			png.getUint8(offset + 16) === 1
		) {
			// pHYs, in metres
			const pixelsPerMetre = png.getUint32(offset + 8);
			if (pixelsPerMetre) return 72 / (0.0254 * pixelsPerMetre);
		}
		offset += length + 12;
	}
	return 72 / 96;
}
