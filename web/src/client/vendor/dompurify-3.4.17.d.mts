// Minimal type declarations for the vendored DOMPurify 3.4.17 ESM build (only what Sciscape uses).
export interface PurifyConfig {
  USE_PROFILES?: { html?: boolean; svg?: boolean; mathMl?: boolean };
  FORBID_TAGS?: string[];
  FORBID_ATTR?: string[];
  ALLOWED_URI_REGEXP?: RegExp;
  ALLOW_DATA_ATTR?: boolean;
  RETURN_DOM_FRAGMENT?: boolean;
}
export interface DOMPurifyI {
  readonly isSupported: boolean;
  sanitize(source: string, config: PurifyConfig & { RETURN_DOM_FRAGMENT: true }): DocumentFragment;
  sanitize(source: string, config?: PurifyConfig): string;
}
declare function createDOMPurify(window?: Window): DOMPurifyI;
declare const purify: DOMPurifyI & typeof createDOMPurify;
export default purify;
