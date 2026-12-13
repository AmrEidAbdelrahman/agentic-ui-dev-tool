#!/usr/bin/env node
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgePaths, ensureConfig, findRoot, savePaired } from './config.js';
import { DaemonClient } from './client.js';
import { DEFAULT_DRIVER, DRIVERS, findDriver } from './drivers/index.js';
import { runAgent } from './run.js';
import { startDaemon } from './server.js';
import { runSetup, SETUP_AGENTS, setupReport } from './setup.js';

/** Set by the plugin build: this file is the one-file bundle, safe to copy on its own. */
declare const __AGENTIC_UI_BUNDLE__: boolean | undefined;
const BUNDLED = typeof __AGENTIC_UI_BUNDLE__ !== 'undefined' && __AGENTIC_UI_BUNDLE__;

const HELP = `agentic-ui-bridge <command> [--root <dir>] [--agent <name>]

Commands:
  daemon   Run the bridge daemon in the foreground (normally started for you)
  mcp      Connect a coding agent to the bridge (starts the daemon if needed).
           --agent picks its driver: ${DRIVERS.map((d) => d.name).join(', ')} (default ${DEFAULT_DRIVER.name})
  setup    Connect another coding agent to the bridge: ${SETUP_AGENTS.join(', ')}
           (Claude Code uses the agentic-ui plugin instead)
  stop     Stop this project's bridge daemon
  pair     Print a code to pair the Chrome extension with this project's bridge
  config   Print this project's bridge config, creating it if missing

The project root is the nearest folder with .agentic-ui/local.json, else the git root.`;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function healthOf(port: number, token: string): Promise<{ project?: string } | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { headers: { 'x-agentic-ui-token': token }, signal: AbortSignal.timeout(1500) });
    return res.ok ? ((await res.json()) as { project?: string }) : null;
  } catch {
    return null;
  }
}

async function daemon(root: string): Promise<void> {
  const config = await ensureConfig(root);
  try {
    const d = await startDaemon({ root, ...config, savePaired: (paired) => savePaired(root, paired) });
    console.error(`[agentic-ui] bridge for ${root} listening on ${d.url}`);
    const pidFile = bridgePaths(root).pid;
    writeFileSync(pidFile, String(process.pid));
    const stop = () => void d.close().then(() => { rmSync(pidFile, { force: true }); process.exit(0); });
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    // Another bridge with our token answering means this project's daemon already runs.
    if (await healthOf(config.port, config.token)) {
      console.error(`[agentic-ui] bridge already running on port ${config.port}`);
      return;
    }
    throw new Error(`port ${config.port} is used by another program; change "port" in .agentic-ui/local.json`);
  }
}

/** Starts the daemon if needed, asks it for a pairing code, and prints it. */
async function pair(root: string): Promise<void> {
  const config = await ensureConfig(root);
  const client = new DaemonClient(root, config);
  await client.ensureRunning();
  const { code } = await client.call<{ code: string }>('POST', '/pair/start');
  process.stdout.write(`
Pairing code for ${path.basename(root)}:

    ${code}

In Chrome, open your app's localhost page, click the Agentic UI extension,
open its settings, and enter this code in the site's pairing box.
The code works once and expires in 5 minutes.
`);
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  const rootArg = arg('--root');
  // Claude Code sets CLAUDE_PROJECT_DIR for plugin MCP servers, whose working directory isn't guaranteed.
  const root = rootArg ? path.resolve(rootArg) : findRoot(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  switch (cmd) {
    case 'daemon': return daemon(root);
    case 'mcp': {
      const name = arg('--agent') ?? DEFAULT_DRIVER.name;
      const driver = findDriver(name);
      if (!driver) throw new Error(`no agent driver "${name}"; choose one of: ${DRIVERS.map((d) => d.name).join(', ')}`);
      return runAgent(root, driver);
    }
    case 'setup': {
      const agent = process.argv[3];
      if (!agent || agent.startsWith('-')) throw new Error(`name the agent: setup <${SETUP_AGENTS.join('|')}>`);
      process.stdout.write(`${setupReport(runSetup(agent, { root, running: fileURLToPath(import.meta.url), bundled: BUNDLED }))}\n`);
      return;
    }
    case 'stop': {
      const pidFile = bridgePaths(root).pid;
      let pid: number;
      try { pid = Number(readFileSync(pidFile, 'utf8')); } catch { console.error('[agentic-ui] no bridge running'); return; }
      try { process.kill(pid, 'SIGTERM'); console.error(`[agentic-ui] stopped bridge (pid ${pid})`); }
      catch { rmSync(pidFile, { force: true }); console.error('[agentic-ui] no bridge running'); }
      return;
    }
    case 'pair': return pair(root);
    case 'config': {
      const config = await ensureConfig(root);
      process.stdout.write(`${JSON.stringify({ root, ...config }, null, 2)}\n`);
      return;
    }
    default:
      console.error(HELP);
      process.exitCode = cmd === undefined || cmd === '--help' || cmd === '-h' ? 0 : 1;
  }
}

main().catch((err: unknown) => {
  console.error(`[agentic-ui] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
