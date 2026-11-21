// Choose line endings across one hard-break-delimited run. The cost is the
// squared unused measure for prose; titles fill the available width first.
export function lineEnds(
	words: { width: number; space: number }[],
	measure: number,
	title: boolean,
	justify = false,
): number[] {
	if (!words.length) return [];
	if (title) {
		// Fill the full title measure, then rescue a short final line.
		const ends: number[] = [];
		let width = 0,
			start = 0;
		for (let i = 0; i < words.length; i++) {
			const word = words[i];
			if (i > start && width + word.space + word.width > measure) {
				ends.push(i);
				start = i;
				width = 0;
			}
			width += word.width + (i === start ? 0 : word.space);
		}
		if (ends.length) {
			const previousStart = ends[ends.length - 2] ?? 0;
			while (width < measure * 0.25 && start > previousStart + 1) {
				const extended = words[start - 1].width + words[start].space + width;
				if (extended > measure) break;
				width = extended;
				start--;
			}
			ends[ends.length - 1] = start;
		}
		return [...ends, words.length];
	}
	const cost = new Float64Array(words.length + 1);
	const next = new Uint32Array(words.length);
	for (let i = words.length - 1; i >= 0; i--) {
		let used = 0,
			gaps = 0,
			best = Infinity;
		for (let j = i; j < words.length; j++) {
			used += words[j].width + (j === i ? 0 : words[j].space);
			if (j > i && words[j].space) gaps++;
			if (used > measure && j > i) break;
			const slack = Math.max(0, measure - used);
			const last = j + 1 === words.length;
			let penalty = slack * slack;
			// Prefer breaks that spread the spare width over several word spaces.
			if (justify) penalty /= gaps || 0.1;
			if (last)
				penalty =
					i > 0 && used < measure * 0.22 ? (measure * 0.22 - used) ** 2 : 0;
			const score = penalty + cost[j + 1];
			if (score <= best) {
				best = score;
				next[i] = j + 1;
			}
		}
		cost[i] = best;
	}
	const ends: number[] = [];
	for (let i = 0; i < words.length; i = next[i]) ends.push(next[i]);
	return ends;
}

// Operate on visible words so an italic p or a Markdown soft break does
// not interrupt a comparison. Explicit hard breaks delimit separate runs.
const number = /^[+−-]?(?:\d+(?:[.,]\d+)*|\.\d+)(?:[eE][+−-]?\d+)?$/;
const unit =
	/^(?:(?:[fpnµμumkMGT]?)(?:g|m|s|L|l|mol|Hz|Pa|W|V|A|J|N|F|K|M|B|bp)|kg|h|min|ms|°C|°F|%)(?:[²³])?(?:\/\w+)?$/u;
export function scientificGroupLength(
	words: { text: string }[],
	at: number,
): number {
	const first = words[at].text.replace(/^[([“"]+/, "");
	const second = words[at + 1]?.text.replace(/[.,;:!?)\]]+$/, "") ?? "";
	if (number.test(first) && unit.test(second)) return 2;
	if (
		/^(?:fig(?:ure)?|tab(?:le)?|eq(?:uation)?|sec(?:tion)?)\.?$/i.test(first) &&
		/^\(?[A-Z]?\d+(?:\.\d+)*[a-z]?$/i.test(second)
	)
		return 2;
	const third = words[at + 2]?.text.replace(/[.,;:!?)\]]+$/, "") ?? "";
	if (
		/^[pP]$/.test(first) &&
		/^(?:[<>=≤≥≈]|[<>]=)$/.test(second) &&
		number.test(third)
	)
		return 3;
	return 1;
}

// Return the part left of the decimal point, including a sign or grouping commas.
// A parenthesized interval or uncertainty is a suffix of the leading estimate.
export function numericPrefix(value: string): string | undefined {
	return /^([+−-]?(?:\d{1,3}(?:,\d{3})+|\d+|(?=\.\d)))(?:\.\d+)?(?:[eE][+−-]?\d+)?%?(?:\s*(?:\([\d.,\s+−–%-]+\)|±\s*\d+(?:\.\d+)?))?$/.exec(
		value,
	)?.[1];
}

// Allocate the printable measure to each column according to its natural
// width. Once a short column fits, distribute its surplus to the others.
export function tableWidths(
	preferred: number[],
	width: number,
	numericFirst = false,
): number[] {
	// Keep a short leading number column at its measured width, including cell padding.
	if (
		numericFirst &&
		preferred.length > 1 &&
		preferred[0] <= Math.min(32, width / preferred.length)
	) {
		return [
			preferred[0],
			...tableWidths(preferred.slice(1), width - preferred[0]),
		];
	}
	const widths = preferred.map(() => Math.min(32, width / preferred.length));
	let free = width - widths.reduce((sum, w) => sum + w, 0);
	const weights = preferred.map((w) => Math.sqrt(Math.max(1, w)));
	let open = preferred.map((_, i) => i);
	while (open.length && free > 0.001) {
		const total = open.reduce((sum, i) => sum + weights[i], 0);
		const step = free;
		for (const i of open) {
			const delta = Math.max(
				0,
				Math.min(preferred[i] - widths[i], (step * weights[i]) / total),
			);
			widths[i] += delta;
			free -= delta;
		}
		open = open.filter((i) => preferred[i] - widths[i] > 0.001);
	}
	return widths.map((w) => w + free / widths.length);
}
