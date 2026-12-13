import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_EXCLUDE, DEFAULT_INCLUDE, type SourceAttributeOptions } from './transform.js';
import type { LoaderOptions } from './options.js';

export type { SourceAttributeOptions } from './transform.js';

declare const __dirname: string | undefined;

/** Absolute path of the CommonJS loader, which webpack and Turbopack can both load. */
export function loaderPath(): string {
  if (typeof __dirname === 'string') return join(__dirname, 'loader.cjs');
  return fileURLToPath(new URL('./loader.cjs', import.meta.url));
}

/** Loader options as JSON, the form Turbopack requires. */
export function loaderOptions(options: SourceAttributeOptions, root?: string): LoaderOptions {
  const out: LoaderOptions = {};
  const r = options.root ?? root;
  if (r) out.root = r;
  if (options.sourceAttribute) out.sourceAttribute = options.sourceAttribute;
  if (options.componentAttribute !== undefined) out.componentAttribute = options.componentAttribute;
  if (options.include) out.include = options.include.source;
  if (options.exclude) out.exclude = options.exclude.source;
  return out;
}

export interface WebpackRule {
  test: RegExp;
  exclude: RegExp;
  enforce: 'pre';
  use: Array<{ loader: string; options: LoaderOptions }>;
}

/** A webpack rule that runs the loader before Babel, SWC or ts-loader see the file. */
export function webpackRule(options: SourceAttributeOptions = {}, root?: string): WebpackRule {
  return {
    test: options.include ?? DEFAULT_INCLUDE,
    exclude: options.exclude ?? DEFAULT_EXCLUDE,
    enforce: 'pre',
    use: [{ loader: loaderPath(), options: loaderOptions(options, root) }],
  };
}

interface Compiler {
  context?: string;
  options: { mode?: string; context?: string; module: { rules: unknown[] } };
}

/**
 * webpack plugin.
 *
 * ```js
 * const { AgenticSourcePlugin } = require('@agentic-ui/build-plugin/webpack');
 * module.exports = { plugins: [new AgenticSourcePlugin({ enabled: process.env.APP_ENV === 'staging' })] };
 * ```
 */
export class AgenticSourcePlugin {
  constructor(private readonly options: SourceAttributeOptions = {}) {}

  apply(compiler: Compiler): void {
    if (this.options.enabled === false) return;
    if (!this.options.dev && compiler.options.mode === 'development') return;
    compiler.options.module.rules.unshift(webpackRule(this.options, compiler.options.context ?? compiler.context));
  }
}

export default AgenticSourcePlugin;
