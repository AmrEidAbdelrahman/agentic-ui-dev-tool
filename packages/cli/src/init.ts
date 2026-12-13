import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ensureConfig, readConfig } from '@agentic-ui/bridge';
import { detectProject, InitError, type PackageManager, type Project } from './detect.js';
import { devModule, envVar, EXTENSION_PACKAGES, MARKER, nextComponent, PACKAGES, SKILL, VITE_HOOK } from './templates.js';

export interface InitOptions {
  /** The app folder (with package.json). */
  cwd: string;
  /** Install the packages with the project's package manager. Default true. */
  install?: boolean;
  /** Runs the install command; replaceable in tests. */
  run?: (command: string, args: string[], cwd: string) => Promise<void>;
  /** Hook the toolbar in even though a Docker volume holds node_modules (packages installed in the container). */
  wire?: boolean;
  /**
   * For the Chrome extension: install only the bridge and write the Claude Code
   * setup. No toolbar code goes into the app.
   */
  extension?: boolean;
  /** Also register the bridge with Cursor (`.cursor/mcp.json`). Done anyway when the project has a `.cursor` folder. */
  cursor?: boolean;
}

export interface Change {
  file: string;
  action: 'created' | 'updated' | 'unchanged';
  note?: string;
}

export interface InitResult {
  project: Project;
  changes: Change[];
  /** Steps init couldn't do safely; the developer does them by hand. */
  manual: string[];
  installCommand: string;
  /** Whether the toolbar code was added and hooked into the app. */
  wired: boolean;
  /** Set up for the Chrome extension only. */
  extension: boolean;
}

function installCommand(pm: PackageManager, packages: string[]): [string, string[]] {
  switch (pm) {
    case 'pnpm': return ['pnpm', ['add', '-D', ...packages]];
    case 'yarn': return ['yarn', ['add', '-D', ...packages]];
    case 'bun': return ['bun', ['add', '-d', ...packages]];
    case 'npm': return ['npm', ['install', '-D', ...packages]];
  }
}

const defaultRun = (command: string, args: string[], cwd: string) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`))));
  });

const posix = (p: string) => p.split(path.sep).join('/');

export async function runInit(options: InitOptions): Promise<InitResult> {
  const extension = options.extension === true;
  const packages = extension ? EXTENSION_PACKAGES : PACKAGES;
  const project = detectProject(path.resolve(options.cwd), { extension });
  const { appDir, root, framework, typescript } = project;
  const changes: Change[] = [];
  const manual: string[] = [];
  const show = (file: string) => posix(path.relative(appDir, file)) || '.';
  const record = (file: string, action: Change['action'], note?: string) =>
    changes.push({ file: show(file), action, ...(note ? { note } : {}) });

  /** Writes a generated file unless one is already there. */
  const generate = (file: string, content: string) => {
    if (!existsSync(file)) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
      record(file, 'created');
    } else {
      const ours = readFileSync(file, 'utf8').includes(MARKER);
      record(file, 'unchanged', ours ? undefined : 'already exists and was not written by init; left as is');
    }
  };

  // 1. Packages first: the generated code imports them, and a missing package
  //    breaks both the dev server and type checks.
  const [cmd, args] = installCommand(project.packageManager, packages);
  const command = `${cmd} ${args.join(' ')}`;
  if (options.install !== false) {
    const pkg = JSON.parse(readFileSync(path.join(appDir, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    const have = { ...pkg.dependencies, ...pkg.devDependencies };
    if (packages.every((p) => have[p])) {
      record(path.join(appDir, 'package.json'), 'unchanged', 'packages already installed');
    } else {
      try {
        await (options.run ?? defaultRun)(cmd, args, appDir);
        record(path.join(appDir, 'package.json'), 'updated', 'installed the dev dependencies');
      } catch (err) {
        throw new InitError(`installing packages failed (${(err as Error).message}). Run it yourself: ${command}`);
      }
    }
  }

  // 2. The dev-only module, and the hook that loads it. Only when the packages
  //    resolve from the app, and not into a Docker setup that can't see them.
  let wired = false;
  const missing = packages.filter((p) => !resolvesFrom(appDir, p));
  const docker = options.wire || extension ? [] : dockerNodeModulesVolumes(root, appDir);
  if (extension) {
    if (missing.length > 0) manual.unshift(`Install the bridge so Claude Code can start it: ${command}`);
  } else if (missing.length > 0) {
    manual.unshift(`The app can't resolve ${missing.join(', ')} yet, so init didn't add any code (it would break the dev server and type checks). Install them (${command}), then run init again.`);
  } else if (docker.length > 0) {
    manual.unshift(`${docker.map(show).join(', ')} keeps node_modules in a Docker volume, so a dev server in that container can't see packages installed here and would fail with "Module not found". init didn't add any code. Install the packages inside the container too (for example \`docker compose exec <service> ${command}\`), then run init again with --wire.`);
  } else {
    wired = true;
    const ts = typescript ? 'ts' : 'js';
    if (framework === 'vite') {
      const entry = project.entry!;
      generate(path.join(path.dirname(entry), `agentic-ui.dev.${ts}`), devModule('vite'));
      const code = readFileSync(entry, 'utf8');
      if (code.includes('agentic-ui.dev')) record(entry, 'unchanged');
      else {
        writeFileSync(entry, `${code.replace(/\s*$/, '\n')}${VITE_HOOK}`);
        record(entry, 'updated', 'loads the toolbar in development');
      }
    } else {
      const layout = project.layout!;
      const dir = path.dirname(layout);
      generate(path.join(dir, `agentic-ui.dev.${ts}`), devModule('next'));
      generate(path.join(dir, `agentic-ui-toolbar.${typescript ? 'tsx' : 'jsx'}`), nextComponent(typescript));
      const code = readFileSync(layout, 'utf8');
      if (code.includes('AgenticUIToolbar')) record(layout, 'unchanged');
      else if (!code.includes('</body>')) {
        manual.push(`Add \`import { AgenticUIToolbar } from './agentic-ui-toolbar';\` to ${show(layout)} and render <AgenticUIToolbar /> inside <body>.`);
      } else {
        const withComponent = /^([ \t]*)<\/body>/m.test(code)
          ? code.replace(/^([ \t]*)<\/body>/m, '$1  <AgenticUIToolbar />\n$1</body>')
          : code.replace('</body>', '<AgenticUIToolbar /></body>');
        // After any leading directives ('use strict'), else at the top.
        const directive = withComponent.match(/^(?:\s*(['"])use [\w-]+\1;?[ \t]*\n)*/)![0];
        const updated = `${directive}import { AgenticUIToolbar } from './agentic-ui-toolbar';\n${withComponent.slice(directive.length)}`;
        writeFileSync(layout, updated);
        record(layout, 'updated', 'renders <AgenticUIToolbar /> (nothing in production)');
      }
    }
  }

  // 3. Bridge config: port and token. The .agentic-ui folder ignores itself.
  const hadConfig = readConfig(root) !== null;
  const config = await ensureConfig(root);
  record(path.join(root, '.agentic-ui', 'local.json'), hadConfig ? 'unchanged' : 'created', hadConfig ? undefined : 'bridge port and token (git-ignored)');

  // 4. The browser gets the port and token from a dev-only env file, never from a
  //    module import, so production builds and type checks don't need the file.
  //    The extension pairs instead (`agentic-ui pair`), so it needs no env file.
  if (!extension) writeEnv();
  function writeEnv(): void {
  if (framework === 'other') return;
  const envFile = path.join(appDir, '.env.development.local');
  const line = `${envVar(framework)}=${config.port}:${config.token}`;
  const existing = existsSync(envFile) ? readFileSync(envFile, 'utf8') : undefined;
  const pattern = new RegExp(`^${envVar(framework)}=.*$`, 'm');
  if (existing === undefined) {
    writeFileSync(envFile, `# Agentic UI bridge (${MARKER}). Local only; do not commit.\n${line}\n`, { mode: 0o600 });
    record(envFile, 'created', 'bridge port and token for the dev server');
  } else if (existing.includes(line)) {
    record(envFile, 'unchanged');
  } else {
    writeFileSync(envFile, pattern.test(existing) ? existing.replace(pattern, line) : `${existing.replace(/\s*$/, '\n')}${line}\n`);
    record(envFile, 'updated', 'bridge port and token for the dev server');
  }
  ensureIgnored(envFile, appDir, root, record);
  }

  // 5. Register the MCP server with Claude Code (project scope, shared with the team), and with Cursor if it's used here.
  const cli = posix(path.relative(root, path.join(appDir, 'node_modules/@agentic-ui/bridge/dist/cli.js')));
  registerServer(path.join(root, '.mcp.json'), { command: 'node', args: [cli, 'mcp'] }, 'Claude Code', record, manual);
  if (options.cursor || existsSync(path.join(root, '.cursor'))) {
    // Cursor doesn't say which folder it starts servers in, so the paths go through its ${workspaceFolder}, the folder holding .cursor.
    const ws = '${workspaceFolder}';
    const server = { command: 'node', args: [`${ws}/${cli}`, 'mcp', '--agent', 'cursor', '--root', ws] };
    mkdirSync(path.join(root, '.cursor'), { recursive: true });
    registerServer(path.join(root, '.cursor/mcp.json'), server, 'Cursor', record, manual);
  }

  // 6. The Claude Code skill: "fix the pending annotations".
  const skillFile = path.join(root, '.claude/skills/fix-ui-annotations/SKILL.md');
  if (!existsSync(skillFile)) {
    mkdirSync(path.dirname(skillFile), { recursive: true });
    writeFileSync(skillFile, SKILL);
    record(skillFile, 'created', 'Claude Code skill');
  } else if (readFileSync(skillFile, 'utf8').includes(MARKER) && readFileSync(skillFile, 'utf8') !== SKILL) {
    writeFileSync(skillFile, SKILL);
    record(skillFile, 'updated', 'Claude Code skill');
  } else {
    record(skillFile, 'unchanged');
  }

  return { project, changes, manual, installCommand: command, wired, extension };
}

/** Adds the bridge to an MCP config file's "mcpServers" as "agentic-ui", keeping the other servers. */
function registerServer(file: string, server: { command: string; args: string[] }, agent: string, record: (f: string, a: Change['action'], n?: string) => void, manual: string[]): void {
  let mcp: { mcpServers?: Record<string, unknown> } = {};
  if (existsSync(file)) {
    try { mcp = JSON.parse(readFileSync(file, 'utf8')) as typeof mcp; } catch {
      manual.push(`${path.basename(path.dirname(file)) === '.cursor' ? '.cursor/' : ''}${path.basename(file)} isn't valid JSON, so init left it alone. Add this server under "mcpServers": "agentic-ui": ${JSON.stringify(server)}`);
      return;
    }
  }
  if (JSON.stringify(mcp.mcpServers?.['agentic-ui']) === JSON.stringify(server)) { record(file, 'unchanged'); return; }
  const existed = existsSync(file);
  mcp.mcpServers = { ...mcp.mcpServers, 'agentic-ui': server };
  writeFileSync(file, `${JSON.stringify(mcp, null, 2)}\n`);
  record(file, existed ? 'updated' : 'created', `registers the agentic-ui MCP server with ${agent}`);
}

function ensureIgnored(file: string, appDir: string, root: string, record: (f: string, a: Change['action'], n?: string) => void): void {
  const gitignore = path.join(appDir, '.gitignore');
  const inGit = existsSync(path.join(root, '.git'));
  let ignored: boolean;
  if (inGit) {
    ignored = spawnSync('git', ['check-ignore', '-q', file], { cwd: appDir }).status === 0;
  } else {
    // Not a git repo yet: make sure a future one ignores it if there's already a .gitignore.
    ignored = !existsSync(gitignore) || /^\s*(\*\.local|\.env\*?\.local|\.env\.development\.local)\s*$/m.test(readFileSync(gitignore, 'utf8'));
  }
  if (ignored) return;
  const before = existsSync(gitignore) ? readFileSync(gitignore, 'utf8') : '';
  writeFileSync(gitignore, `${before.replace(/\s*$/, before ? '\n\n' : '')}# Local env files (hold the agentic-ui bridge token)\n.env*.local\n`);
  record(gitignore, before ? 'updated' : 'created', 'ignores .env*.local');
}

/** Whether `pkg` is installed where Node would find it from `appDir` (including hoisted monorepo installs). */
function resolvesFrom(appDir: string, pkg: string): boolean {
  for (let dir = appDir; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'node_modules', pkg, 'package.json'))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

/**
 * Compose files that mount a volume over node_modules. A dev server in such a
 * container sees the source (including init's generated files) but not packages
 * installed on the host.
 */
function dockerNodeModulesVolumes(root: string, appDir: string): string[] {
  const found = new Set<string>();
  for (const dir of new Set([appDir, root])) {
    let names: string[];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!/^(docker-)?compose([.-][\w.-]+)?\.ya?ml$/.test(name)) continue;
      const file = path.join(dir, name);
      if (/^\s*-\s*["']?(?:[^"'\s]*:)?\/?[^"'\s]*\/node_modules["']?\s*$/m.test(readFileSync(file, 'utf8'))) found.add(file);
    }
  }
  return [...found];
}
