import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: Object.fromEntries(Object.entries({
      '@agentic-ui/core': '../core/src/index.ts',
      '@agentic-ui/handler-jira': '../handler-jira/src/index.ts',
      '@agentic-ui/handler-azure-devops': '../handler-azure-devops/src/index.ts',
      '@agentic-ui/handler-slack': '../handler-slack/src/index.ts',
      '@agentic-ui/handler-github': '../handler-github/src/index.ts',
      '@agentic-ui/handler-gitlab': '../handler-gitlab/src/index.ts',
      '@agentic-ui/handler-linear': '../handler-linear/src/index.ts',
      '@agentic-ui/handler-clickup': '../handler-clickup/src/index.ts',
    }).map(([name, file]) => [name, fileURLToPath(new URL(file, import.meta.url))])),
  },
  // e2e/ holds Playwright specs; they run with `playwright test`.
  define: { __FIREFOX__: 'false' },
  test: { name: 'extension', environment: 'node', include: ['test/**/*.test.ts'] },
});
