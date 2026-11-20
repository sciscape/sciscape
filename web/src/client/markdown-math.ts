import { inlineMathEnd } from './math.ts';
import type { MarkdownIt } from './vendor/markdown-it-15.0.3.mjs';

/** Tokenize before Markdown consumes TeX escapes, emphasis or the alignment ampersands. */
export function enableMath(md: MarkdownIt): void {
  md.inline.ruler.before('escape', 'sci_math', (state, silent) => {
    const end = inlineMathEnd(state.src, state.pos, state.posMax);
    if (end === state.pos) return false;
    if (!silent) state.push('sci_math', 'span', 0).content = state.src.slice(state.pos + 1, end - 1);
    state.pos = end;
    return true;
  });
  md.block.ruler.after(
    'fence',
    'sci_display',
    (state, start, end, silent) => {
      const line = (i: number) => state.src.slice((state.bMarks[i] ?? 0) + (state.tShift[i] ?? 0), state.eMarks[i]).trimEnd();
      const first = line(start);
      if (!first.startsWith('$$') || (state.sCount[start] ?? 0) - state.blkIndent >= 4) return false;
      let close = start;
      let source: string;
      if (first === '$$') {
        for (close++; close < end; close++) {
          if (line(close) && (state.sCount[close] ?? 0) < state.blkIndent) return false;
          if (line(close) === '$$') break;
        }
        if (close === end) return false;
        source = state.getLines(start + 1, close, state.blkIndent, false);
      } else {
        if (!first.endsWith('$$') || first.length <= 4) return false;
        source = first.slice(2, -2);
      }
      if (!silent) {
        state.push('sci_display', 'div', 0).content = source;
        state.line = close + 1;
      }
      return true;
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  );
  // Only escaped source goes through the Markdown HTML sanitizer. Typeset the resulting text nodes afterwards.
  md.renderer.rules.sci_math = (tokens, i) => `<span class="sci-math">${md.utils.escapeHtml(tokens[i]?.content ?? '')}</span>`;
  md.renderer.rules.sci_display = (tokens, i) => `<div class="sci-display">${md.utils.escapeHtml(tokens[i]?.content ?? '')}</div>`;
}
