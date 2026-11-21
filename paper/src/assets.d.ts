declare module "*.woff" {
	const bytes: Uint8Array<ArrayBuffer>;
	export default bytes;
}

declare module "svg-to-pdfkit" {
	export default function drawSvg(
		doc: PDFKit.PDFDocument,
		svg: string,
		x: number,
		y: number,
		options: { width: number; height: number; assumePt: boolean },
	): void;
}
