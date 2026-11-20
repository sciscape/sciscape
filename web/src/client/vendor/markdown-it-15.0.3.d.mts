// Minimal type declarations for the vendored markdown-it 15.0.3 browser ESM build (only what Sciscape uses).
export interface MarkdownItOptions {
  html?: boolean;
  linkify?: boolean;
  typographer?: boolean;
  breaks?: boolean;
}
export interface MarkdownIt {
  options: MarkdownItOptions;
  utils: { escapeHtml(source: string): string };
  inline: { ruler: { before(name: string, rule: string, fn: (state: InlineState, silent: boolean) => boolean): void } };
  block: { ruler: { after(name: string, rule: string, fn: (state: BlockState, start: number, end: number, silent: boolean) => boolean, options: { alt: string[] }): void } };
  parse(source: string, env: object): Token[];
  renderer: {
    rules: Record<string, (tokens: Token[], index: number) => string>;
    render(tokens: Token[], options: MarkdownItOptions, env: object): string;
  };
  render(source: string): string;
  disable(rules: string | string[], ignoreInvalid?: boolean): MarkdownIt;
  validateLink(url: string): boolean;
}
export interface Token {
  type: string;
  tag: string;
  content: string;
  children: Token[] | null;
  attrGet(name: string): string | null;
  attrSet(name: string, value: string): void;
}
declare function markdownit(options?: MarkdownItOptions): MarkdownIt;
declare function markdownit(preset: 'default' | 'zero' | 'commonmark', options?: MarkdownItOptions): MarkdownIt;
export default markdownit;

interface InlineState {
  src: string;
  pos: number;
  posMax: number;
  push(type: string, tag: string, nesting: number): Token;
}
interface BlockState {
  src: string;
  line: number;
  bMarks: number[];
  eMarks: number[];
  tShift: number[];
  sCount: number[];
  blkIndent: number;
  getLines(start: number, end: number, indent: number, keepLastLF: boolean): string;
  push(type: string, tag: string, nesting: number): Token;
}
