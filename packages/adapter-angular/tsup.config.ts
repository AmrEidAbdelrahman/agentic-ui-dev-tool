import { defineConfig } from 'tsup';

export default defineConfig([
  // npm entry: core stays an import so it is shared with the toolbar and other adapters.
  { entry: ['src/index.ts'], format: 'esm', clean: true },
  // Self-contained bundle for script injection in the e2e tests.
  { entry: ['src/index.ts'], format: 'iife', globalName: 'AgenticUIAngular', noExternal: ['@agentic-ui/core'] },
]);
