import { defineConfig } from 'tsup';

export default defineConfig([
  // npm entry: core stays an import so it is shared with adapters and handlers.
  { entry: ['src/index.ts'], format: 'esm', clean: true },
  // Self-contained bundle for script injection (tests now, the Chrome extension in Phase 2).
  { entry: ['src/index.ts'], format: 'iife', globalName: 'AgenticUIToolbar', noExternal: [/.*/], minify: true },
]);
