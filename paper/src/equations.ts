import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import "mathjax-full/js/input/tex/ams/AmsConfiguration.js";

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);

export function equationLayout() {
	const document = mathjax.document("", {
		InputJax: new TeX({
			packages: ["base", "ams"],
			formatError: (_: unknown, error: Error) => {
				throw error;
			},
		}),
		OutputJax: new SVG({ fontCache: "none" }),
	});
	return (source: string, size: number, display: boolean) => {
		const container = document.convert(source, { display });
		const svg = adaptor.tags(container, "svg")[0];
		const [, top, width, height] = adaptor
			.getAttribute(svg, "viewBox")
			.split(/\s+/)
			.map(Number);
		// MathJax's SVG viewBox uses 1000 units per em, with the text baseline at y=0.
		const scale = size / 1000;
		adaptor.setAttribute(svg, "width", String(width * scale));
		adaptor.setAttribute(svg, "height", String(height * scale));
		return {
			svg: adaptor.outerHTML(svg),
			width: width * scale,
			ascent: -top * scale,
			descent: (height + top) * scale,
		};
	};
}
