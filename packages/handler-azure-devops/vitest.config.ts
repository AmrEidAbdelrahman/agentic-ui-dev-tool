import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@agentic-ui/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)) } },
  test: { name: 'handler-azure-devops', environment: "node", include: ['test/**/*.test.ts'] },
});
