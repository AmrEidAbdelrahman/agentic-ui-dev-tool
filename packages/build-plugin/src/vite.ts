import type { Plugin } from 'vite';
import { shouldTransform, transformSource, type SourceAttributeOptions } from './transform.js';

export type { SourceAttributeOptions } from './transform.js';

/**
 * Vite plugin. Runs before other plugins, so it sees the JSX as written.
 *
 * ```ts
 * import { agenticSource } from '@agentic-ui/build-plugin/vite';
 * export default defineConfig({ plugins: [agenticSource({ enabled: process.env.APP_ENV === 'staging' }), react()] });
 * ```
 */
export function agenticSource(options: SourceAttributeOptions = {}): Plugin {
  let root = options.root;
  return {
    name: 'agentic-ui:source',
    enforce: 'pre',
    apply: (_config, env) => options.enabled !== false && (options.dev === true || env.command === 'build'),
    configResolved(config) {
      root ??= config.root;
    },
    transform(code, id) {
      if (!shouldTransform(id, options)) return null;
      return transformSource(code, id, { ...options, root });
    },
  };
}

export default agenticSource;
