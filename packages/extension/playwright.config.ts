import path from 'node:path';
import { defineConfig } from '@playwright/test';

const fixtures = path.resolve(import.meta.dirname, '../../fixtures');

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  // Each test launches its own Chromium with the extension loaded.
  fullyParallel: false,
  workers: 1,
  webServer: [
    { command: 'node_modules/.bin/vite --port 5121 --strictPort', cwd: `${fixtures}/vite-react19`, url: 'http://localhost:5121', reuseExistingServer: true },
    { command: 'node_modules/.bin/vite --port 5122 --strictPort', cwd: `${fixtures}/vite-react18`, url: 'http://localhost:5122', reuseExistingServer: true },
    {
      command: 'node_modules/.bin/next dev --port 5123', cwd: `${fixtures}/next-app`, url: 'http://localhost:5123/orders',
      reuseExistingServer: true, timeout: 120_000, env: { NEXT_TELEMETRY_DISABLED: '1' },
    },
    { command: 'node_modules/.bin/vite --port 5141 --strictPort', cwd: `${fixtures}/vite-vue`, url: 'http://localhost:5141', reuseExistingServer: true },
    { command: 'node_modules/.bin/vite --port 5142 --strictPort', cwd: `${fixtures}/vite-svelte`, url: 'http://localhost:5142', reuseExistingServer: true },
    { command: 'node_modules/.bin/vite --port 5143 --strictPort', cwd: `${fixtures}/vite-angular`, url: 'http://localhost:5143', reuseExistingServer: true },
    // Staging builds tagged by @agentic-ui/build-plugin: production frameworks, attributes only.
    { command: 'node_modules/.bin/vite build --mode staging && node_modules/.bin/vite preview --mode staging --port 5151 --strictPort', cwd: `${fixtures}/vite-vue`, url: 'http://localhost:5151', reuseExistingServer: true },
    { command: 'node_modules/.bin/vite build --mode staging && node_modules/.bin/vite preview --mode staging --port 5152 --strictPort', cwd: `${fixtures}/vite-svelte`, url: 'http://localhost:5152', reuseExistingServer: true },
    // A real Angular CLI app: ng serve, and a staging configuration that keeps dev mode (optimization.scripts: false).
    {
      command: 'node_modules/.bin/ng serve --port 5144', cwd: `${fixtures}/angular-cli`, url: 'http://localhost:5144',
      reuseExistingServer: true, timeout: 180_000, env: { NG_CLI_ANALYTICS: 'false' },
    },
    {
      command: 'node_modules/.bin/ng build --configuration staging && node_modules/.bin/vite preview --outDir dist-staging/browser --port 5153 --strictPort',
      cwd: `${fixtures}/angular-cli`, url: 'http://localhost:5153', reuseExistingServer: true, timeout: 180_000, env: { NG_CLI_ANALYTICS: 'false' },
    },
  ],
});
