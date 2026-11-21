// One run of prose between two full-width objects. Measure once, then place
// lines in reading order. Heights include trailing paragraph/section spacing.
export type ColumnLine = {
	height: number;
	keepNext?: boolean;
	startsBlock?: boolean;
	startsSection?: boolean;
	paint(x: number, y: number): void;
};

export function flowColumns(
	lines: ColumnLine[],
	left: number,
	right: number,
	top: number,
	bottom: number,
	pageTop: number,
	newPage: () => number,
): number {
	const sums = [0];
	for (const line of lines) sums.push(sums[sums.length - 1] + line.height);
	const height = (start: number, end: number) => sums[end] - sums[start];
	function permitsBreak(start: number, end: number) {
		if (end === lines.length) return true;
		if (lines[end - 1].keepNext) return false;
		if (lines[end].startsBlock) return true;
		// Inside a paragraph, leave at least two lines in each fragment.
		return (
			end - start >= 2 &&
			!lines[end - 1].startsBlock &&
			end + 1 < lines.length &&
			!lines[end + 1].startsBlock
		);
	}
	function fit(start: number, available: number, enforceBreaks = true) {
		let end = start;
		while (end < lines.length && height(start, end + 1) <= available) end++;
		while (enforceBreaks && end > start && !permitsBreak(start, end)) end--;
		return end;
	}
	function paint(start: number, end: number, x: number) {
		let y = top;
		for (let i = start; i < end; i++) {
			lines[i].paint(x, y);
			y += lines[i].height;
		}
		return y;
	}
	let start = 0;
	while (start < lines.length) {
		const available = bottom - top;
		let split = fit(start, available);
		if (split === start) {
			if (top !== pageTop) {
				top = newPage();
				continue;
			}
			// On a fresh page, an exceptionally tall line can make a legal
			// paragraph break impossible. Keep the content in reading order.
			split = fit(start, available, false);
			if (split === start)
				throw new Error("Column line exceeds the printable page");
		}
		const end = fit(split, available);
		if (end === lines.length && !(split === end && end - start < 4)) {
			// Prefer a paragraph boundary when it costs less than one line of balance.
			let best = Infinity,
				splitAtEnd = split;
			for (let i = start + 1; i <= split; i++) {
				if (!permitsBreak(start, i) || height(i, end) > available) continue;
				// Allow up to two body lines to move across the split if that lets the
				// next section start at the top of the second column.
				const sectionBonus = lines[i]?.startsSection ? 56 : 0;
				const score =
					Math.abs(height(start, i) - height(i, end)) +
					(i < end && !lines[i].startsBlock ? 12 : 0) - sectionBonus;
				if (score < best) {
					best = score;
					splitAtEnd = i;
				}
			}
			if (best < Infinity) split = splitAtEnd;
		}
		const finish = Math.max(
			paint(start, split, left),
			paint(split, end, right),
		);
		if (end === lines.length) return finish;
		start = end;
		top = newPage();
	}
	return top;
}
