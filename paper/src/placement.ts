import type { manuscript } from "./manuscript.js";
type Token = ReturnType<typeof manuscript>[number];

function paragraphText(block: Token[]) {
	if (block[0]?.type !== "paragraph_open") return "";
	return (block[1]?.children ?? [])
		.filter((t) => t.type === "text" || t.type === "softbreak")
		.map((t) => (t.type === "softbreak" ? " " : t.content))
		.join("");
}

function firstLabel(text: string) {
	const label = /^(Figure|Fig\.|Table)\s+(\d+)\b/i.exec(text.trim());
	if (label)
		return (
			(label[1].toLowerCase() === "table" ? "table" : "figure") + " " + label[2]
		);
}

// Work with complete top-level Markdown blocks. Only an explicit, local
// callout can move an object, and its authored caption travels with it.
export function placeCallouts(
	tokens: Token[],
	paths: readonly string[],
): Token[] {
	const blocks: Token[][] = [];
	for (const token of tokens) {
		if (!blocks.length || (token.level === 0 && token.nesting !== -1))
			blocks.push([]);
		blocks[blocks.length - 1].push(token);
	}
	const output: Token[] = [];
	const groups: { tokens: Token[]; prose: string; label?: string }[] = [];
	function finishSection() {
		const anchors = new Map<string, number>();
		const order = groups.map((_, i) => i);
		for (let i = 0; i < groups.length; i++) {
			const g = groups[i];
			const earlier = g.label && anchors.get(g.label);
			if (typeof earlier === "number") order[i] = earlier + 0.5;
			for (const m of g.prose.matchAll(
				/\b(Fig(?:ure)?\.?|Table)\s+(\d+)(?:[a-z])?\b/gi,
			)) {
				const key = (/^tab/i.test(m[1]) ? "table" : "figure") + " " + m[2];
				if (!anchors.has(key)) anchors.set(key, i);
			}
		}
		for (const i of groups.map((_, i) => i).sort((a, b) => order[a] - order[b]))
			for (const t of groups[i].tokens) output.push(t);
		groups.length = 0;
	}
	for (let i = 0; i < blocks.length; i++) {
		const block = blocks[i];
		if (block[0].type === "heading_open") finishSection();
		const prose = paragraphText(block);
		const inline = block[1]?.children;
		const path =
			inline?.length === 1 && inline[0].type === "image"
				? inline[0].attrGet("src")
				: null;
		const number = typeof path === "string" ? paths.indexOf(path) + 1 : 0;
		if (number) {
			const label = "figure " + number;
			const next = blocks[i + 1];
			const caption = next && firstLabel(paragraphText(next)) === label;
			groups.push({
				tokens: caption ? block.concat(blocks[++i]) : block,
				label,
				prose: "",
			});
		} else if (blocks[i + 1]?.[0].type === "table_open" && prose) {
			// Keep a table beside its introductory paragraph, even if that
			// paragraph also cites a figure.
			const label = firstLabel(prose);
			groups.push({
				tokens: block.concat(blocks[++i]),
				prose,
				label: label?.startsWith("table ") ? label : undefined,
			});
		} else groups.push({ tokens: block, prose });
	}
	finishSection();
	return output;
}
