// Minimal type declarations for the vendored markdown-it 15.0.3 browser ESM build (only what Sciscape uses).
export interface MarkdownItOptions {
  html?: boolean;
  linkify?: boolean;
  typographer?: boolean;
  breaks?: boolean;
}
export interface MarkdownIt {
  render(source: string): string;
  disable(rules: string | string[], ignoreInvalid?: boolean): MarkdownIt;
  validateLink(url: string): boolean;
}
declare function markdownit(options?: MarkdownItOptions): MarkdownIt;
declare function markdownit(preset: 'default' | 'zero' | 'commonmark', options?: MarkdownItOptions): MarkdownIt;
export default markdownit;
