import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  resolve: {
    alias: {
      '@agentic-ui/core': src('../core/src/index.ts'),
      '@agentic-ui/adapter-react/sourcemap': src('../adapter-react/src/sourcemap.ts'),
      '@agentic-ui/adapter-react': src('../adapter-react/src/index.ts'),
    },
  },
  test: { name: 'bridge', environment: 'node', include: ['test/**/*.test.ts'], testTimeout: 20_000 },
});
