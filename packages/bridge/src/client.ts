import { spawn } from 'node:child_process';
import { openSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { bridgePaths, type LocalConfig } from './config.js';
import { BRIDGE_API } from './server.js';

/** Thrown for answers from the daemon that aren't 2xx. */
export class BridgeError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Talks to the project's bridge daemon, starting it if it isn't running. */
export class DaemonClient {
  constructor(
    readonly root: string,
    private readonly config: LocalConfig,
    private readonly spawnDaemon: () => void = () => defaultSpawn(root),
  ) {}

  private async request<T>(method: string, path: string, body?: unknown, timeoutMs = 10_000, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await fetch(`http://127.0.0.1:${this.config.port}${path}`, {
      method,
      headers: { 'x-agentic-ui-token': this.config.token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new BridgeError(res.status, data.error ?? `bridge returned HTTP ${res.status}`);
    return data;
  }

  /** The daemon's API level, or null when it isn't answering. Daemons from before levels report 1. */
  async api(): Promise<number | null> {
    try {
      const h = await this.request<{ api?: number }>('GET', '/health', undefined, 1500);
      return typeof h.api === 'number' ? h.api : 1;
    } catch {
      return null;
    }
  }

  async healthy(): Promise<boolean> {
    return (await this.api()) !== null;
  }

  /**
   * Starts the daemon if it isn't running. One left running by an older bridge
   * (the plugin was updated) is stopped and replaced, so new endpoints exist.
   */
  async ensureRunning(): Promise<void> {
    const api = await this.api();
    if (api !== null && api >= BRIDGE_API) return;
    if (api !== null && !(await this.stopOld())) return; // can't stop it: keep using it
    this.spawnDaemon();
    for (let i = 0; i < 50; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (await this.healthy()) return;
    }
    throw new Error(`the bridge daemon didn't start; see ${bridgePaths(this.root).log}`);
  }

  /** Stops the project's daemon through its pid file and waits for the port to free up. */
  private async stopOld(): Promise<boolean> {
    const pidFile = bridgePaths(this.root).pid;
    let pid: number;
    try { pid = Number(readFileSync(pidFile, 'utf8')); } catch { return false; }
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return false;
    try { process.kill(pid, 'SIGTERM'); } catch { rmSync(pidFile, { force: true }); return false; }
    console.error(`[agentic-ui] replacing an older bridge daemon (pid ${pid})`);
    for (let i = 0; i < 50; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (!(await this.healthy())) return true;
    }
    return false;
  }

  /** Calls the daemon; if it isn't reachable, starts it and retries once. */
  async call<T>(method: string, path: string, body?: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<T> {
    try {
      return await this.request<T>(method, path, body, timeoutMs, signal);
    } catch (err) {
      if (!(err instanceof TypeError) || signal?.aborted) throw err; // HTTP errors are real answers; fetch failures mean "not running"
      await this.ensureRunning();
      return this.request<T>(method, path, body, timeoutMs, signal);
    }
  }
}

function defaultSpawn(root: string): void {
  // The script running now is the CLI: cli.js from the npm package, or the plugin's single-file bridge.
  const entry = process.argv[1];
  const cli = entry && /\.(c|m)?js$/.test(entry) ? entry : fileURLToPath(new URL('./cli.js', import.meta.url));
  const log = openSync(bridgePaths(root).log, 'a');
  spawn(process.execPath, [cli, 'daemon', '--root', root], { detached: true, stdio: ['ignore', log, log] }).unref();
}
