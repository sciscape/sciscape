// Minimal type declarations for the vendored markdown-it 15.0.3 browser ESM build (only what Sciscape uses).
export interface MarkdownItOptions {
  html?: boolean;
  linkify?: boolean;
  typographer?: boolean;
  breaks?: boolean;
}
export interface MarkdownIt {
  options: MarkdownItOptions;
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
