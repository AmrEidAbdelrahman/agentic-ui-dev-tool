import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Test against core's source, not a possibly stale dist build.
  resolve: { alias: { '@agentic-ui/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)) } },
  test: { name: 'adapter-angular', environment: 'jsdom', include: ['test/**/*.test.ts'] },
});
