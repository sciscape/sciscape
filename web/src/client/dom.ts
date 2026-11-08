/** Small DOM helpers. Text is always assigned through textContent, never parsed as HTML. */

type Child = Node | string | null | undefined | false;

export interface Props {
  className?: string;
  text?: string;
  attrs?: Record<string, string>;
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  for (const [name, value] of Object.entries(props.attrs ?? {})) node.setAttribute(name, value);
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

export function link(text: string, href: string, rel = 'noopener noreferrer'): HTMLAnchorElement {
  const a = h('a', { text });
  a.href = href;
  a.rel = rel;
  return a;
}

export function button(text: string, onClick: () => void, className = ''): HTMLButtonElement {
  const b = h('button', { text, className });
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
}

/** Offer verified bytes as a download. HTML, SVG, and other types are never rendered inline. */
export function saveBytes(bytes: Uint8Array, path: string): void {
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = path.split('/').pop() || 'file';
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'issue' in error) {
    const issue = (error as { issue: { message?: string; code?: string } }).issue;
    return `${issue.message ?? 'Check failed'}${issue.code ? ` (${issue.code})` : ''}`;
  }
  return error instanceof Error ? error.message : String(error);
}
