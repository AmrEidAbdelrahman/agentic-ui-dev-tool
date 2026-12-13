import { shouldTransform, transformSource } from './transform.js';
import { toTransformOptions, type LoaderOptions } from './options.js';

/** The slice of webpack's loader context this loader uses; Turbopack provides the same. */
interface LoaderContext {
  resourcePath: string;
  rootContext?: string;
  getOptions?: () => unknown;
  query?: unknown;
  callback: (err: Error | null, code?: string, map?: unknown) => void;
  cacheable?: (flag?: boolean) => void;
}

/** webpack / Turbopack loader: adds `data-source` and `data-component` to JSX host elements. */
export default function agenticSourceLoader(this: LoaderContext, code: string, map?: unknown): void {
  this.cacheable?.(true);
  const raw = ((this.getOptions?.() ?? (typeof this.query === 'object' ? this.query : undefined)) ?? {}) as LoaderOptions;
  const options = toTransformOptions(raw, this.rootContext);
  if (!shouldTransform(this.resourcePath, options)) {
    this.callback(null, code, map);
    return;
  }
  const result = transformSource(code, this.resourcePath, options);
  if (!result) this.callback(null, code, map);
  else this.callback(null, result.code, result.map);
}
