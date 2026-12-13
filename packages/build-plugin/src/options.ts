import type { SourceAttributeOptions } from './transform.js';

/** JSON-safe options: Turbopack passes loader options as JSON, so RegExps travel as strings. */
export interface LoaderOptions {
  root?: string;
  sourceAttribute?: string;
  componentAttribute?: string | false;
  include?: string;
  exclude?: string;
}

export function toTransformOptions(raw: LoaderOptions, fallbackRoot?: string): SourceAttributeOptions {
  const out: SourceAttributeOptions = {};
  const root = raw.root ?? fallbackRoot;
  if (root) out.root = root;
  if (raw.sourceAttribute) out.sourceAttribute = raw.sourceAttribute;
  if (raw.componentAttribute !== undefined) out.componentAttribute = raw.componentAttribute;
  if (raw.include) out.include = new RegExp(raw.include);
  if (raw.exclude) out.exclude = new RegExp(raw.exclude);
  return out;
}
