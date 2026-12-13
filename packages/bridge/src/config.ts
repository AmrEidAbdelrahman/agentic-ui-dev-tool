import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';

export const DIR = '.agentic-ui';

/** Written by `init` (or by the bridge on first run); git-ignored. */
export interface LocalConfig {
  port: number;
  token: string;
  /** Exact origins allowed to call the bridge. Default: any localhost origin. */
  origins?: string[];
  /** Chrome extensions paired with `agentic-ui pair`, each with its own token. */
  paired?: PairedClient[];
}

export interface PairedClient {
  /** The extension's ID: requests must come from `chrome-extension://<id>`. */
  id: string;
  token: string;
  createdAt: string;
}

export function bridgePaths(root: string) {
  const dir = path.join(root, DIR);
  return {
    dir,
    config: path.join(dir, 'local.json'),
    annotations: path.join(dir, 'annotations.json'),
    log: path.join(dir, 'bridge.log'),
    pid: path.join(dir, 'bridge.pid'),
    screenshots: path.join(dir, 'screenshots'),
    flows: path.join(dir, 'flows'),
  };
}

/**
 * The nearest directory with `.agentic-ui/local.json`, up to the git root, else the git root,
 * else `start`. It never looks above the git root: a stray config in a parent (say, the home
 * folder, after an agent started the bridge there) must not take over the projects under it.
 */
export function findRoot(start = process.cwd()): string {
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    if (existsSync(bridgePaths(dir).config)) return dir;
    if (existsSync(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) break;
  }
  return path.resolve(start);
}

export function readConfig(root: string): LocalConfig | null {
  try {
    const c = JSON.parse(readFileSync(bridgePaths(root).config, 'utf8')) as Partial<LocalConfig>;
    if (typeof c.port !== 'number' || typeof c.token !== 'string' || c.token.length < 16) return null;
    const config: LocalConfig = { port: c.port, token: c.token };
    if (Array.isArray(c.origins)) config.origins = c.origins.filter((o): o is string => typeof o === 'string');
    if (Array.isArray(c.paired)) {
      config.paired = c.paired.filter((p): p is PairedClient =>
        !!p && typeof p.id === 'string' && /^[a-p]{32}$/.test(p.id) && typeof p.token === 'string' && p.token.length >= 32);
    }
    return config;
  } catch {
    return null;
  }
}

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

async function pickPort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const port = 47000 + Math.floor(Math.random() * 2000);
    if (await isFree(port)) return port;
  }
  throw new Error('no free port found in 47000-48999');
}

/**
 * Reads `.agentic-ui/local.json`, creating it with a free port and a random token
 * if missing. The folder gets its own `.gitignore` so it is never committed.
 */
export async function ensureConfig(root: string): Promise<LocalConfig> {
  const existing = readConfig(root);
  if (existing) return existing;
  const p = bridgePaths(root);
  mkdirSync(p.dir, { recursive: true });
  writeFileSync(path.join(p.dir, '.gitignore'), '# Local bridge state: never commit.\n*\n');
  const config: LocalConfig = { port: await pickPort(), token: randomBytes(24).toString('hex') };
  writeFileSync(p.config, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  return config;
}

/** Saves the paired extensions, keeping the rest of local.json as it is. */
export function savePaired(root: string, paired: PairedClient[]): void {
  const file = bridgePaths(root).config;
  let current: Record<string, unknown> = {};
  try { current = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { /* rewrite below */ }
  writeFileSync(file, `${JSON.stringify({ ...current, paired }, null, 2)}\n`, { mode: 0o600 });
}
