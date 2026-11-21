import MarkdownIt from "markdown-it";

export type Span = {
	text: string;
	math?: boolean;
	code?: boolean;
	bold?: boolean;
	italic?: boolean;
	link?: string;
};

function inlineEnd(text: string, start: number, limit: number): number {
	if (
		text[start] !== "$" ||
		text[start - 1] === "$" ||
		text[start + 1] === "$" ||
		/\s/.test(text[start + 1] ?? " ")
	)
		return start;
	for (let i = start + 1; i < limit; i++) {
		if (text[i] === "\\" && ["$", "\\"].includes(text[i + 1])) {
			i++;
			continue;
		}
		if (/[\r\n`]/.test(text[i])) break;
		if (text[i] === "$") {
			if (!/\s/.test(text[i - 1]) && !/[$0-9]/.test(text[i + 1] ?? ""))
				return i + 1;
			break;
		}
	}
	return start;
}

export function metadataSpans(text: string): Span[] {
	const spans: Span[] = [];
	let plain = "";
	for (let i = 0; i < text.length; ) {
		if (text.startsWith("\\$", i)) {
			plain += "$";
			i += 2;
			continue;
		}
		const end = inlineEnd(text, i, text.length);
		if (end === i) {
			plain += text[i++];
			continue;
		}
		if (plain) spans.push({ text: plain });
		plain = "";
		spans.push({ text: text.slice(i + 1, end - 1), math: true });
		i = end;
	}
	if (plain) spans.push({ text: plain });
	return spans;
}

const md = new MarkdownIt({ html: false });
md.inline.ruler.before("escape", "equation", (state, silent) => {
	const end = inlineEnd(state.src, state.pos, state.posMax);
	if (end === state.pos) return false;
	if (!silent)
		state.push("equation", "", 0).content = state.src.slice(
			state.pos + 1,
			end - 1,
		);
	state.pos = end;
	return true;
});
md.block.ruler.after(
	"fence",
	"display_equation",
	(state, start, end, silent) => {
		const line = (i: number) =>
			state.src
				.slice(state.bMarks[i] + state.tShift[i], state.eMarks[i])
				.trimEnd();
		if (line(start) !== "$$" || state.sCount[start] - state.blkIndent >= 4)
			return false;
		let close = start + 1;
		while (close < end && line(close) !== "$$") {
			if (line(close) && state.sCount[close] < state.blkIndent) return false;
			close++;
		}
		if (close === end) return false;
		if (!silent) {
			state.push("display_equation", "", 0).content = state.getLines(
				start + 1,
				close,
				state.blkIndent,
				false,
			);
			state.line = close + 1;
		}
		return true;
	},
	{ alt: ["paragraph", "reference", "blockquote", "list"] },
);

export const manuscript = (source: string) => md.parse(source, {});
type Token = ReturnType<typeof manuscript>[number];
export function readSpans(tokens: Token[]): Span[] {
	const spans: Span[] = [];
	let bold = false,
		italic = false;
	let link: string | undefined;
	for (const t of tokens) {
		switch (t.type) {
			case "strong_open":
				bold = true;
				break;
			case "strong_close":
				bold = false;
				break;
			case "em_open":
				italic = true;
				break;
			case "em_close":
				italic = false;
				break;
			case "link_open": {
				const href = String(t.attrGet("href") ?? "");
				link = /^(https?:\/\/|mailto:)/i.test(href) ? href : undefined;
				break;
			}
			case "link_close":
				link = undefined;
				break;
			case "image":
				spans.push({ text: "[Image: " + (t.content || "figure") + "]" });
				break;
			case "softbreak":
				spans.push({ text: " " });
				break;
			case "hardbreak":
				spans.push({ text: "\n" });
				break;
			case "text":
			case "code_inline":
			case "equation":
				spans.push({
					text: t.content,
					math: t.type === "equation",
					code: t.type === "code_inline",
					bold,
					italic,
					link,
				});
				break;
			default:
				throw new Error(
					"Unsupported inline Markdown in paper prototype: " + t.type,
				);
		}
	}
	return spans;
}
