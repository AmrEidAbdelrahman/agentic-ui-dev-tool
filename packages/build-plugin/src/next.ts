import type { SourceAttributeOptions } from './transform.js';
import { loaderOptions, loaderPath, webpackRule } from './webpack.js';

export type { SourceAttributeOptions } from './transform.js';

// Structural types, so the package doesn't depend on `next`.
type WebpackConfig = { module?: { rules?: unknown[] }; [key: string]: unknown };
type WebpackContext = { dev: boolean; dir: string; [key: string]: unknown };
type TurbopackRules = Record<string, unknown>;
export interface NextConfig {
  webpack?: ((config: WebpackConfig, context: WebpackContext) => WebpackConfig) | null;
  turbopack?: { rules?: TurbopackRules; [key: string]: unknown };
  [key: string]: unknown;
}
type NextConfigFn = (phase: string, ctx: { defaultConfig: NextConfig }) => NextConfig | Promise<NextConfig>;

/** Turbopack globs for the files the loader handles. `.ts` can't hold JSX, so it's left out. */
const TURBOPACK_GLOBS = ['*.tsx', '*.jsx', '*.js', '*.mjs'];

function turbopackRules(existing: TurbopackRules | undefined, options: SourceAttributeOptions): TurbopackRules {
  const rules: TurbopackRules = { ...existing };
  // `foreign` is node_modules; `development` is `next dev`.
  const condition = options.dev ? { not: 'foreign' } : { all: [{ not: 'foreign' }, { not: 'development' }] };
  const ours = {
    loaders: [{ loader: loaderPath(), options: loaderOptions(options, process.cwd()) }],
    condition,
  };
  for (const glob of TURBOPACK_GLOBS) {
    const prev = rules[glob];
    rules[glob] = prev === undefined ? ours : [ours, ...(Array.isArray(prev) ? prev : [prev])];
  }
  return rules;
}

function apply(config: NextConfig, options: SourceAttributeOptions): NextConfig {
  const userWebpack = config.webpack;
  return {
    ...config,
    webpack(webpackConfig: WebpackConfig, ctx: WebpackContext) {
      const out = userWebpack ? userWebpack(webpackConfig, ctx) : webpackConfig;
      if (ctx.dev && !options.dev) return out;
      out.module ??= {};
      out.module.rules ??= [];
      out.module.rules.unshift(webpackRule(options, ctx.dir));
      return out;
    },
    turbopack: { ...config.turbopack, rules: turbopackRules(config.turbopack?.rules, options) },
  };
}

/**
 * Wraps a Next.js config. Works with webpack and Turbopack builds.
 *
 * ```js
 * import { withAgenticSource } from '@agentic-ui/build-plugin/next';
 * export default withAgenticSource(nextConfig, { enabled: process.env.APP_ENV === 'staging' });
 * ```
 */
export function withAgenticSource(config: NextConfig, options?: SourceAttributeOptions): NextConfig;
export function withAgenticSource(config: NextConfigFn, options?: SourceAttributeOptions): NextConfigFn;
export function withAgenticSource(
  config: NextConfig | NextConfigFn = {},
  options: SourceAttributeOptions = {},
): NextConfig | NextConfigFn {
  if (options.enabled === false) return config;
  if (typeof config === 'function') return async (phase, ctx) => apply(await config(phase, ctx), options);
  return apply(config, options);
}

export default withAgenticSource;
