import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { InitError, PACKAGES, runInit, SKILL } from '../src/index.js';

/** A temp project. Unless `packages: false`, the @agentic-ui packages look installed. */
function project(files: Record<string, string>, opts: { packages?: boolean } = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'agentic-ui-init-'));
  if (opts.packages !== false) {
    for (const p of PACKAGES) files = { ...files, [`node_modules/${p}/package.json`]: '{}' };
  }
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

const read = (dir: string, file: string) => readFileSync(path.join(dir, file), 'utf8');
const pkg = (deps: Record<string, string>) => JSON.stringify({ name: 'app', dependencies: deps });

const VITE = {
  'package.json': pkg({ react: '19', 'react-dom': '19', vite: '8' }),
  'tsconfig.json': '{}',
  'index.html': '<!doctype html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>',
  'src/main.tsx': "import { createRoot } from 'react-dom/client';\ncreateRoot(document.getElementById('root')!).render(null);\n",
};

const NEXT_LAYOUT = `import './globals.css';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
      </body>
    </html>
  );
}
`;

describe('init for Cursor', () => {
  it('registers the bridge in .cursor/mcp.json when the project uses Cursor, keeping other servers', async () => {
    const dir = project({ ...VITE, '.cursor/mcp.json': JSON.stringify({ mcpServers: { other: { command: 'x' } } }) });
    await runInit({ cwd: dir, install: false });
    expect(JSON.parse(read(dir, '.cursor/mcp.json'))).toEqual({
      mcpServers: {
        other: { command: 'x' },
        'agentic-ui': {
          command: 'node',
          args: ['${workspaceFolder}/node_modules/@agentic-ui/bridge/dist/cli.js', 'mcp', '--agent', 'cursor', '--root', '${workspaceFolder}'],
        },
      },
    });
    expect((await runInit({ cwd: dir, install: false })).changes.find((c) => c.file.endsWith('.cursor/mcp.json'))?.action).toBe('unchanged');
  });

  it('leaves Cursor alone unless asked or already used', async () => {
    const dir = project(VITE);
    await runInit({ cwd: dir, install: false });
    expect(existsSync(path.join(dir, '.cursor'))).toBe(false);
    await runInit({ cwd: dir, install: false, cursor: true });
    expect(JSON.parse(read(dir, '.cursor/mcp.json')).mcpServers['agentic-ui'].args).toContain('cursor');
  });
});

describe('init on a Vite app', () => {
  it('writes the dev module, hooks the entry, and sets up the bridge', async () => {
    const dir = project(VITE);
    const r = await runInit({ cwd: dir, install: false });
    expect(r.project.framework).toBe('vite');

    expect(read(dir, 'src/agentic-ui.dev.ts')).toContain('mcpFromEnv(import.meta.env.VITE_AGENTIC_UI_BRIDGE)');
    expect(read(dir, 'src/main.tsx')).toContain("if (import.meta.env.DEV) void import('./agentic-ui.dev').then((m) => m.start());");

    const config = JSON.parse(read(dir, '.agentic-ui/local.json'));
    expect(read(dir, '.env.development.local')).toContain(`VITE_AGENTIC_UI_BRIDGE=${config.port}:${config.token}`);
    expect(JSON.parse(read(dir, '.mcp.json'))).toEqual({
      mcpServers: { 'agentic-ui': { command: 'node', args: ['node_modules/@agentic-ui/bridge/dist/cli.js', 'mcp'] } },
    });
    expect(read(dir, '.claude/skills/fix-ui-annotations/SKILL.md')).toBe(SKILL);
    expect(r.manual).toEqual([]);
    expect(r.wired).toBe(true);
  });

  it('changes nothing the second time', async () => {
    const dir = project(VITE);
    await runInit({ cwd: dir, install: false });
    const main = read(dir, 'src/main.tsx');
    const r = await runInit({ cwd: dir, install: false });
    expect(r.changes.every((c) => c.action === 'unchanged')).toBe(true);
    expect(read(dir, 'src/main.tsx')).toBe(main);
  });

  it('writes .js files in a JavaScript project', async () => {
    const { 'tsconfig.json': _, ...js } = VITE;
    const dir = project({ ...js, 'index.html': VITE['index.html'].replace('main.tsx', 'main.jsx'), 'src/main.jsx': 'console.log(1);\n' });
    await runInit({ cwd: dir, install: false });
    expect(existsSync(path.join(dir, 'src/agentic-ui.dev.js'))).toBe(true);
  });
});

describe('init on a Next.js app', () => {
  it('adds a client component to the root layout', async () => {
    const dir = project({ 'package.json': pkg({ react: '19', next: '16' }), 'tsconfig.json': '{}', 'src/app/layout.tsx': NEXT_LAYOUT });
    await runInit({ cwd: dir, install: false });
    const layout = read(dir, 'src/app/layout.tsx');
    expect(layout.startsWith("import { AgenticUIToolbar } from './agentic-ui-toolbar';\nimport './globals.css';")).toBe(true);
    expect(layout).toContain('        {children}\n        <AgenticUIToolbar />\n      </body>');
    expect(read(dir, 'src/app/agentic-ui-toolbar.tsx')).toContain("if (process.env.NODE_ENV === 'development')");
    expect(read(dir, 'src/app/agentic-ui.dev.ts')).toContain('process.env.NEXT_PUBLIC_AGENTIC_UI_BRIDGE');
    expect(read(dir, '.env.development.local')).toMatch(/^NEXT_PUBLIC_AGENTIC_UI_BRIDGE=\d+:[0-9a-f]{48}$/m);
  });

  it('asks for a manual step when the layout has no <body>', async () => {
    const dir = project({ 'package.json': pkg({ react: '19', next: '16' }), 'app/layout.js': 'export default function L({ children }) { return children; }\n' });
    const r = await runInit({ cwd: dir, install: false });
    expect(r.manual[0]).toContain('render <AgenticUIToolbar /> inside <body>');
    expect(read(dir, 'app/layout.js')).not.toContain('AgenticUIToolbar');
  });
});

describe('monorepos and existing files', () => {
  it('puts bridge and Claude Code files at the git root, and merges .mcp.json', async () => {
    const root = project({
      '.mcp.json': JSON.stringify({ mcpServers: { other: { command: 'x' } } }),
      ...Object.fromEntries(Object.entries(VITE).map(([k, v]) => [`apps/web/${k}`, v])),
    });
    spawnSync('git', ['init', '-q'], { cwd: root });
    const app = path.join(root, 'apps/web');
    const r = await runInit({ cwd: app, install: false });
    expect(r.project.root).toBe(root);
    expect(existsSync(path.join(root, '.agentic-ui/local.json'))).toBe(true);
    expect(JSON.parse(read(root, '.mcp.json')).mcpServers).toEqual({
      other: { command: 'x' },
      'agentic-ui': { command: 'node', args: ['apps/web/node_modules/@agentic-ui/bridge/dist/cli.js', 'mcp'] },
    });
    expect(existsSync(path.join(root, '.claude/skills/fix-ui-annotations/SKILL.md'))).toBe(true);
    // Not ignored by git yet, so init adds .env*.local to the app's .gitignore.
    expect(read(app, '.gitignore')).toContain('.env*.local');
    expect(spawnSync('git', ['check-ignore', '-q', '.env.development.local'], { cwd: app }).status).toBe(0);
  });

  it('keeps other variables in an existing env file and leaves foreign files alone', async () => {
    const dir = project({ ...VITE, '.env.development.local': 'VITE_API=http://localhost:3000\nVITE_AGENTIC_UI_BRIDGE=1:old\n', 'src/agentic-ui.dev.ts': '// mine\n' });
    const r = await runInit({ cwd: dir, install: false });
    const env = read(dir, '.env.development.local');
    expect(env).toContain('VITE_API=http://localhost:3000');
    expect(env.match(/VITE_AGENTIC_UI_BRIDGE=/g)).toHaveLength(1);
    expect(env).not.toContain('1:old');
    expect(read(dir, 'src/agentic-ui.dev.ts')).toBe('// mine\n');
    expect(r.changes.find((c) => c.file === 'src/agentic-ui.dev.ts')?.note).toContain('not written by init');
  });

  it("doesn't overwrite an unreadable .mcp.json", async () => {
    const dir = project({ ...VITE, '.mcp.json': '{ broken' });
    const r = await runInit({ cwd: dir, install: false });
    expect(read(dir, '.mcp.json')).toBe('{ broken');
    expect(r.manual.some((m) => m.includes(".mcp.json isn't valid JSON"))).toBe(true);
  });
});

describe('safety', () => {
  it('adds no code while the packages are missing', async () => {
    const dir = project(VITE, { packages: false });
    const r = await runInit({ cwd: dir, install: false });
    expect(r.wired).toBe(false);
    expect(existsSync(path.join(dir, 'src/agentic-ui.dev.ts'))).toBe(false);
    expect(read(dir, 'src/main.tsx')).toBe(VITE['src/main.tsx']);
    expect(r.manual[0]).toContain("can't resolve @agentic-ui/toolbar");
    expect(existsSync(path.join(dir, '.mcp.json'))).toBe(true); // the rest is still set up
  });

  it('finds packages hoisted to a monorepo root', async () => {
    const root = project({ ...Object.fromEntries(Object.entries(VITE).map(([k, v]) => [`apps/web/${k}`, v])) });
    expect((await runInit({ cwd: path.join(root, 'apps/web'), install: false })).wired).toBe(true);
  });

  it.each([
    ['named volume', '      - muse-web-node-modules:/app/node_modules'],
    ['anonymous volume', '      - /app/node_modules'],
  ])("doesn't wire into Docker setups that hide node_modules (%s)", async (_, line) => {
    const compose = `services:\n  web:\n    volumes:\n      - ./:/app\n${line}\n`;
    const dir = project({ ...VITE, 'docker-compose.yml': compose });
    const r = await runInit({ cwd: dir, install: false });
    expect(r.wired).toBe(false);
    expect(r.manual[0]).toContain('docker-compose.yml keeps node_modules in a Docker volume');
    expect(r.manual[0]).toContain('--wire');
    expect(existsSync(path.join(dir, 'src/agentic-ui.dev.ts'))).toBe(false);

    const again = await runInit({ cwd: dir, install: false, wire: true });
    expect(again.wired).toBe(true);
    expect(read(dir, 'src/main.tsx')).toContain('agentic-ui.dev');
  });

  it('ignores compose files that only mount source', async () => {
    const dir = project({ ...VITE, 'compose.yaml': 'services:\n  web:\n    volumes:\n      - ./src:/app/src\n' });
    expect((await runInit({ cwd: dir, install: false })).wired).toBe(true);
  });
});

describe('install', () => {
  it('uses the package manager from the lockfile, and skips when already installed', async () => {
    const dir = project({ ...VITE, 'pnpm-lock.yaml': '' });
    const run = vi.fn(async () => {});
    await runInit({ cwd: dir, run });
    expect(run).toHaveBeenCalledWith('pnpm', ['add', '-D', ...PACKAGES], dir);

    const installed = project({ ...VITE, 'package.json': JSON.stringify({ dependencies: { react: '19', vite: '8' }, devDependencies: Object.fromEntries(PACKAGES.map((p) => [p, '0'])) }) });
    const run2 = vi.fn(async () => {});
    await runInit({ cwd: installed, run: run2 });
    expect(run2).not.toHaveBeenCalled();
  });

  it('gives the command to run by hand when install fails', async () => {
    const dir = project({ ...VITE, 'yarn.lock': '' });
    await expect(runInit({ cwd: dir, run: async () => { throw new Error('offline'); } }))
      .rejects.toThrow(`installing packages failed (offline). Run it yourself: yarn add -D ${PACKAGES.join(' ')}`);
  });
});

describe('unsupported projects', () => {
  it.each([
    [{}, 'no package.json'],
    [{ 'package.json': pkg({ vue: '3', vite: '8' }) }, "doesn't use React"],
    [{ 'package.json': pkg({ react: '19', webpack: '5' }) }, 'neither Vite nor Next.js'],
    [{ 'package.json': pkg({ react: '19', next: '16' }), 'pages/_app.tsx': '' }, 'Pages Router is not supported'],
  ])('%#: explains what is wrong', async (files, message) => {
    const dir = project(files as Record<string, string>);
    await expect(runInit({ cwd: dir, install: false })).rejects.toBeInstanceOf(InitError);
    await expect(runInit({ cwd: dir, install: false })).rejects.toThrow(message);
  });
});

describe('init --extension', () => {
  it('sets up the bridge and skill without touching the app code', async () => {
    const dir = project({ 'package.json': pkg({ vue: '3' }) }, { packages: false });
    mkdirSync(path.join(dir, 'node_modules/@agentic-ui/bridge'), { recursive: true });
    writeFileSync(path.join(dir, 'node_modules/@agentic-ui/bridge/package.json'), '{}');
    const r = await runInit({ cwd: dir, install: false, extension: true });
    expect(r.extension).toBe(true);
    expect(r.wired).toBe(false);
    expect(r.project.framework).toBe('other');
    expect(existsSync(path.join(dir, '.env.development.local'))).toBe(false);
    expect(existsSync(path.join(dir, '.agentic-ui/local.json'))).toBe(true);
    expect(JSON.parse(read(dir, '.mcp.json')).mcpServers['agentic-ui'].args).toEqual(['node_modules/@agentic-ui/bridge/dist/cli.js', 'mcp']);
    expect(read(dir, '.claude/skills/fix-ui-annotations/SKILL.md')).toContain('## Fixing Jira tickets');
    expect(read(dir, '.claude/skills/fix-ui-annotations/SKILL.md')).toContain('## Fixing Azure DevOps work items');
    expect(read(dir, '.claude/skills/fix-ui-annotations/SKILL.md')).toContain('## Fixing GitHub issues');
    expect(read(dir, '.claude/skills/fix-ui-annotations/SKILL.md')).toContain('## Fixing Linear issues');
    expect(read(dir, '.claude/skills/fix-ui-annotations/SKILL.md')).toContain('## Fixing GitLab issues');
    expect(r.manual).toEqual([]);
  });

  it('installs only the bridge', async () => {
    const dir = project(VITE, { packages: false });
    const run = vi.fn(async () => {});
    const r = await runInit({ cwd: dir, extension: true, run });
    expect(run).toHaveBeenCalledWith('npm', ['install', '-D', '@agentic-ui/bridge'], dir);
    expect(read(dir, 'src/main.tsx')).not.toContain('agentic-ui');
    expect(r.manual[0]).toContain('Install the bridge');
  });
});
