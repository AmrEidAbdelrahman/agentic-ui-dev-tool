import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

const fixtures = path.resolve(import.meta.dirname, '../../fixtures');

/** Uses PW_CHROMIUM, else any cached headless shell, else Playwright's own download. */
function chromiumPath(): string | undefined {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const cache = path.join(homedir(), '.cache/ms-playwright');
  if (!existsSync(cache)) return undefined;
  for (const dir of readdirSync(cache).filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse()) {
    const exe = path.join(cache, dir, 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (existsSync(exe)) return exe;
  }
  return undefined;
}


const executablePath = chromiumPath();

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: true,
  use: executablePath ? { launchOptions: { executablePath } } : {},
  webServer: [
    { command: 'node_modules/.bin/vite --port 5143 --strictPort', cwd: `${fixtures}/vite-angular`, url: 'http://localhost:5143', reuseExistingServer: true },
  ],
});
