import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { findRoot } from '@agentic-ui/bridge';

/** 'other' only in extension mode, where no toolbar code is written. */
export type Framework = 'vite' | 'next' | 'other';
export type PackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm';

export interface Project {
  /** Folder with the app's package.json (where init runs). */
  appDir: string;
  /** Where `.agentic-ui/`, `.mcp.json` and `.claude/` go: the git root, or an existing bridge root. */
  root: string;
  framework: Framework;
  packageManager: PackageManager;
  typescript: boolean;
  /** Vite: the entry module from index.html. */
  entry?: string;
  /** Next.js: the App Router root layout. */
  layout?: string;
}

export class InitError extends Error {}

function readJson(file: string): Record<string, any> {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, any>;
  } catch {
    throw new InitError(`couldn't read ${file}`);
  }
}

function detectPackageManager(appDir: string, root: string, pkg: Record<string, any>): PackageManager {
  const declared = typeof pkg.packageManager === 'string' ? pkg.packageManager.split('@')[0] : undefined;
  if (declared === 'pnpm' || declared === 'yarn' || declared === 'bun' || declared === 'npm') return declared;
  for (let dir = appDir; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
    if (existsSync(path.join(dir, 'yarn.lock'))) return 'yarn';
    if (existsSync(path.join(dir, 'bun.lock')) || existsSync(path.join(dir, 'bun.lockb'))) return 'bun';
    if (existsSync(path.join(dir, 'package-lock.json'))) return 'npm';
    if (dir === root || path.dirname(dir) === dir) return 'npm';
  }
}

function viteEntry(appDir: string): string {
  const html = path.join(appDir, 'index.html');
  if (!existsSync(html)) throw new InitError('found Vite but no index.html; add the dev-only import to your entry file by hand (see the README)');
  const m = readFileSync(html, 'utf8').match(/<script[^>]*type=["']module["'][^>]*src=["']([^"']+)["']/i)
    ?? readFileSync(html, 'utf8').match(/<script[^>]*src=["']([^"']+)["'][^>]*type=["']module["']/i);
  if (!m) throw new InitError("couldn't find the module script in index.html");
  const entry = path.join(appDir, m[1]!.replace(/^\//, ''));
  if (!existsSync(entry)) throw new InitError(`index.html points at ${m[1]}, which doesn't exist`);
  return entry;
}

function nextLayout(appDir: string): string {
  for (const dir of ['app', 'src/app']) {
    for (const ext of ['tsx', 'jsx', 'js', 'ts']) {
      const file = path.join(appDir, dir, `layout.${ext}`);
      if (existsSync(file)) return file;
    }
  }
  throw new InitError('found Next.js but no App Router root layout (app/layout.tsx); the Pages Router is not supported yet');
}

export function detectProject(appDir: string, options: { extension?: boolean } = {}): Project {
  const pkgFile = path.join(appDir, 'package.json');
  if (!existsSync(pkgFile)) throw new InitError(`no package.json in ${appDir}; run init in your app's folder`);
  const pkg = readJson(pkgFile);
  const deps: Record<string, string> = { ...pkg.dependencies, ...pkg.devDependencies };
  if (options.extension) {
    // The extension needs only the bridge in the repo, so any app works.
    const root = findRoot(appDir);
    return {
      appDir, root, framework: deps.next ? 'next' : deps.vite ? 'vite' : 'other',
      packageManager: detectPackageManager(appDir, root, pkg), typescript: existsSync(path.join(appDir, 'tsconfig.json')),
    };
  }
  if (!deps.react) {
    throw new InitError("this app doesn't use React. Phase 1 supports React with Vite or Next.js; other frameworks can use @agentic-ui/adapter-attributes by hand");
  }
  const framework: Framework | undefined = deps.next ? 'next' : deps.vite ? 'vite' : undefined;
  if (!framework) throw new InitError('found React but neither Vite nor Next.js; set the toolbar up by hand (see the README)');

  const root = findRoot(appDir);
  const project: Project = {
    appDir,
    root,
    framework,
    packageManager: detectPackageManager(appDir, root, pkg),
    typescript: existsSync(path.join(appDir, 'tsconfig.json')),
  };
  if (framework === 'vite') project.entry = viteEntry(appDir);
  else project.layout = nextLayout(appDir);
  return project;
}
