/** Returns the index just past a closing single dollar, or the opening position on failure. */
export function inlineMathEnd(source: string, start: number, limit: number): number {
  if (source[start] !== '$' || source[start - 1] === '$' || source[start + 1] === '$' || /\s/.test(source[start + 1] ?? ' ')) return start;
  for (let pos = start + 1; pos < limit; pos++) {
    const c = source[pos];
    if (c === '\n' || c === '\r' || c === '`') break;
    if (c === '\\' && (source[pos + 1] === '$' || source[pos + 1] === '\\')) {
      pos++;
      continue;
    }
    if (c === '$') {
      if (source[pos + 1] !== '$' && !/\s/.test(source.charAt(pos - 1)) && !/[0-9]/.test(source[pos + 1] ?? '')) return pos + 1;
      break;
    }
  }
  return start;
}

function loadRenderer() {
  const styles = new Promise<void>((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/assets/katex/katex.min.css';
    link.onload = () => resolve();
    link.onerror = () => reject(new Error('Math stylesheet unavailable'));
    document.head.append(link);
  });
  return Promise.all([import('katex'), styles]).then(([module]) => module.default);
}

let renderer: ReturnType<typeof loadRenderer> | undefined;

export async function typeset(node: HTMLElement, source: string, display: boolean): Promise<void> {
  const delimiter = display ? '$$' : '$';
  const literal = delimiter + source + delimiter;
  node.textContent = literal;
  if (source.length > 8192) return;
  try {
    renderer ??= loadRenderer();
    const katex = await renderer;
    katex.render(source, node, { displayMode: display, trust: false, strict: 'ignore', maxExpand: 500, maxSize: 12 });
  } catch {
    node.textContent = literal;
  }
}

/** Fields are plain text outside formulas. Preserve punctuation and treat display delimiters literally. */
export function inlineMetadata(node: HTMLElement, source: string): void {
  if (!source.includes('$')) {
    node.textContent = source;
    return;
  }
  const result = node.ownerDocument.createDocumentFragment();
  let from = 0;
  for (let pos = 0; pos < source.length; pos++) {
    if (source[pos] === '\\') {
      if (source[pos + 1] === '$') {
        result.append(source.slice(from, pos), '$');
        from = pos + 2;
        pos++;
      } else if (source[pos + 1] === '\\') pos++;
      continue;
    }
    if (source.startsWith('$$', pos)) {
      const close = source.indexOf('$$', pos + 2);
      pos = close < 0 ? pos + 1 : close + 1;
      continue;
    }
    const end = inlineMathEnd(source, pos, source.length);
    if (end === pos) continue;
    const math = node.ownerDocument.createElement('span');
    void typeset(math, source.slice(pos + 1, end - 1), false);
    result.append(source.slice(from, pos), math);
    from = end;
    pos = end - 1;
  }
  result.append(source.slice(from));
  node.replaceChildren(result);
}
