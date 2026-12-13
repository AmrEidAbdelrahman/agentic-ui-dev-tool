// Runs `agentic-ui init` on copies of the real fixture apps, then checks the
// two things that matter: production builds contain nothing from the toolbar,
// and in development the toolbar loads and reaches the bridge.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const repo = path.resolve(import.meta.dirname, '../../..');
const cli = path.join(repo, 'packages/cli/dist/cli.js');
const bridgeCli = path.join(repo, 'packages/bridge/dist/cli.js');
const PACKAGES = ['toolbar', 'adapter-react', 'handler-clipboard', 'handler-mcp', 'bridge', 'core'];

/**
 * Copies a fixture next to the original (same depth, so pnpm's relative
 * node_modules links still resolve) and links the workspace packages in, as an
 * install would.
 */
function copyFixture(name: string, copy: string): string {
  const dest = path.join(repo, 'fixtures', copy);
  rmSync(dest, { recursive: true, force: true });
  cpSync(path.join(repo, 'fixtures', name), dest, {
    recursive: true, verbatimSymlinks: true,
    filter: (src) => !/[\\/](\.next|dist|\.vite|\.agentic-ui)$/.test(src) && !src.endsWith('.env.development.local'),
  });
  mkdirSync(path.join(dest, 'node_modules/@agentic-ui'), { recursive: true });
  for (const p of PACKAGES) symlinkSync(`../../../../packages/${p}`, path.join(dest, 'node_modules/@agentic-ui', p));
  // A bridge config marks the copy as the project root. Otherwise init finds this
  // repo's git root and writes .agentic-ui, .mcp.json and .claude there.
  run('node', [bridgeCli, 'config', '--root', dest], dest);
  return dest;
}

function run(cmd: string, args: string[], cwd: string, env: Record<string, string> = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ...env }, timeout: 180_000 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed:\n${r.stdout}\n${r.stderr}`);
  return r.stdout + r.stderr;
}

/** Every file under `dir` whose content contains one of the needles. */
function filesContaining(dir: string, needles: string[]): string[] {
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = path.join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(js|html|css|json|txt|map)$/.test(f)) {
        const text = readFileSync(p, 'utf8');
        for (const n of needles) if (text.includes(n)) hits.push(`${path.relative(dir, p)}: ${n}`);
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return hits;
}

function start(cmd: string, args: string[], cwd: string): ChildProcess {
  return spawn(cmd, args, { cwd, stdio: 'ignore', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }, detached: false });
}

async function waitFor(url: string, ms = 120_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(url)).status < 500) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${url} did not start`);
}

const APPS = [
  {
    fixture: 'vite-react19', copy: '.init-vite', port: 5131, path: '/',
    build: (dir: string) => run('node_modules/.bin/vite', ['build'], dir),
    output: 'dist',
    dev: (dir: string, port: number) => start('node_modules/.bin/vite', ['--port', String(port), '--strictPort'], dir),
  },
  {
    fixture: 'next-app', copy: '.init-next', port: 5132, path: '/orders',
    // Runs Next's TypeScript check too: the generated files must type-check in CI.
    build: (dir: string) => run('node_modules/.bin/next', ['build'], dir),
    output: '.next/static',
    dev: (dir: string, port: number) => start('node_modules/.bin/next', ['dev', '--port', String(port)], dir),
  },
];

for (const app of APPS) {
  test.describe(`init on ${app.fixture}`, () => {
    test.describe.configure({ mode: 'serial' }); // build and dev share the folder
    let dir: string;
    let token: string;
    test.beforeAll(() => {
      dir = copyFixture(app.fixture, app.copy);
      const out = run('node', [cli, 'init', '--skip-install'], dir);
      expect(out).toContain('Next:');
      token = JSON.parse(readFileSync(path.join(dir, '.agentic-ui/local.json'), 'utf8')).token as string;
    });
    test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

    test('production build contains nothing from the toolbar', () => {
      // CI has no .agentic-ui or .env.development.local (both git-ignored): build without them.
      const hidden = ['.env.development.local', '.agentic-ui'].map((f) => path.join(dir, f));
      for (const f of hidden) renameSync(f, `${f}.hidden`);
      try {
        console.log(app.build(dir).split('\n').filter((l) => /built in|Compiled|TypeScript|Route|○|ƒ/.test(l)).join('\n'));
      } finally {
        for (const f of hidden) renameSync(`${f}.hidden`, f);
      }
      const output = path.join(dir, app.output);
      expect(existsSync(output) && readdirSync(output, { recursive: true }).length > 0).toBe(true);
      expect(filesContaining(output, ['Apply filters']).length).toBeGreaterThan(0); // the app itself is there
      expect(filesContaining(path.join(dir, app.output), [token, 'agentic-ui-toolbar', 'data-agentic-ui-ignore', 'AGENTIC_UI_BRIDGE', '@agentic-ui'])).toEqual([]);
    });

    test('in development the toolbar loads and reaches the bridge', async ({ page }) => {
      const daemon = start('node', [bridgeCli, 'daemon', '--root', dir], dir);
      const server = app.dev(dir, app.port);
      try {
        const url = `http://localhost:${app.port}${app.path}`;
        await waitFor(url);
        await page.goto(url);
        await page.waitForSelector('[data-testid="filter-apply"]');
        const tb = page.locator('agentic-ui-toolbar');
        await expect(tb.locator('[data-action="annotate"]')).toBeVisible({ timeout: 30_000 });
        await expect(tb.locator('[data-handler="clipboard"]')).toHaveCount(1);
        await page.keyboard.press('Alt+Shift+KeyA');
        await page.click('[data-testid="filter-apply"]');
        await tb.locator('textarea').fill('From the init test');
        await tb.getByRole('button', { name: 'Add note' }).click();
        await page.keyboard.press('Escape');
        await tb.locator('[data-handler="mcp"]').click();
        await expect(tb.locator('.toast')).toContainText('Sent 1 note to Claude Code');
        const stored = JSON.parse(readFileSync(path.join(dir, '.agentic-ui/annotations.json'), 'utf8'));
        expect(stored.annotations[0]).toMatchObject({ comment: 'From the init test', status: 'pending' });
      } finally {
        server.kill('SIGTERM');
        daemon.kill('SIGTERM');
      }
    });
  });
}
