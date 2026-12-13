// `agentic-ui-bridge setup <agent>`: connects a coding agent other than Claude Code (which
// uses the plugin) to this machine's bridge. Run once, usually with npx from the plugin
// repository. It keeps a copy of the bridge at ~/.agentic-ui/bin/bridge.mjs, so agents start
// it with plain `node` (fast, offline), and adds it to the agent's MCP settings:
//   Codex, Grok Build, Gemini CLI   their user settings; they start servers in the project,
//                                   and the bridge finds the project from there
//   Cursor, Copilot (VS Code)       the project's .cursor/mcp.json / .vscode/mcp.json, with the
//                                   editor's ${userHome} and ${workspaceFolder}, so the file
//                                   can be committed for the team

import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/** Where the shared copy of the bridge lives. */
export const BIN_DIR = path.join('.agentic-ui', 'bin');
export const BIN_FILE = 'bridge.mjs';
/** The name the bridge has in every agent's settings. */
export const SERVER_NAME = 'agentic-ui';

export interface SetupTarget {
  /** As in `--agent`. */
  agent: string;
  label: string;
  /** The settings file, absolute. */
  file: string;
  format: 'toml' | 'json';
  /** For JSON: the key holding the servers ("mcpServers", or "servers" for VS Code). */
  key?: string;
  /** Whether the file is the project's (true) or the user's. */
  project: boolean;
  command: string;
  args: string[];
  /** Extra keys for this agent's server entry. */
  extra?: Record<string, unknown>;
}

export interface SetupResult {
  target: SetupTarget;
  action: 'created' | 'updated' | 'unchanged';
  /** Where the bridge copy is, and whether it changed. */
  bridge: { file: string; copied: boolean };
}

export const SETUP_AGENTS = ['codex', 'grok', 'gemini', 'cursor', 'copilot'] as const;
export type SetupAgent = (typeof SETUP_AGENTS)[number];

/** Each agent's settings file and server entry. `bin` is the bridge copy's absolute path. */
export function setupTarget(agent: SetupAgent, opts: { home: string; root: string; bin: string }): SetupTarget {
  // Editors expand these themselves, so the project file works on every teammate's machine.
  const editorBin = `\${userHome}/${BIN_DIR.split(path.sep).join('/')}/${BIN_FILE}`;
  const editorArgs = (name: string) => [editorBin, 'mcp', '--agent', name, '--root', '${workspaceFolder}'];
  switch (agent) {
    case 'codex':
      // Codex's own default allows 10 s to start and 60 s per call; the bridge waits at most 45.
      return { agent, label: 'Codex', file: path.join(opts.home, '.codex/config.toml'), format: 'toml', project: false, command: 'node', args: [opts.bin, 'mcp', '--agent', 'codex'], extra: { startup_timeout_sec: 20 } };
    case 'grok':
      return { agent, label: 'Grok Build', file: path.join(opts.home, '.grok/config.toml'), format: 'toml', project: false, command: 'node', args: [opts.bin, 'mcp', '--agent', 'grok'] };
    case 'gemini':
      return { agent, label: 'Gemini CLI', file: path.join(opts.home, '.gemini/settings.json'), format: 'json', key: 'mcpServers', project: false, command: 'node', args: [opts.bin, 'mcp', '--agent', 'gemini'] };
    case 'cursor':
      return { agent, label: 'Cursor', file: path.join(opts.root, '.cursor/mcp.json'), format: 'json', key: 'mcpServers', project: true, command: 'node', args: editorArgs('cursor') };
    case 'copilot':
      return { agent, label: 'GitHub Copilot (VS Code)', file: path.join(opts.root, '.vscode/mcp.json'), format: 'json', key: 'servers', project: true, command: 'node', args: editorArgs('copilot'), extra: { type: 'stdio' } };
  }
}

const tomlString = (s: string) => JSON.stringify(s); // TOML basic strings take JSON's escapes for what we write
function tomlValue(v: unknown): string {
  if (typeof v === 'string') return tomlString(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(', ')}]`;
  throw new Error(`can't write ${typeof v} to TOML`);
}

/**
 * The TOML file with our `[mcp_servers.agentic-ui]` table replaced (or added at the end),
 * leaving everything else as it was, comments included.
 */
export function withTomlServer(text: string, entry: Record<string, unknown>): string {
  const header = `[mcp_servers.${SERVER_NAME}]`;
  const table = [header, ...Object.entries(entry).map(([k, v]) => `${k} = ${tomlValue(v)}`)].join('\n');
  const lines = text.split('\n');
  const isOurs = (l: string) => /^\s*\[\s*mcp_servers\s*\.\s*("agentic-ui"|agentic-ui)\s*\]\s*(#.*)?$/.test(l);
  const start = lines.findIndex(isOurs);
  if (start < 0) {
    const body = text.replace(/\s*$/, '');
    return `${body}${body ? '\n\n' : ''}${table}\n`;
  }
  // Our table runs to the next table header (including our own sub-tables, e.g. [mcp_servers.agentic-ui.env]).
  let end = start + 1;
  while (end < lines.length && !(/^\s*\[/.test(lines[end]!) && !lines[end]!.includes(`${SERVER_NAME}.`))) end++;
  while (end > start + 1 && lines[end - 1]!.trim() === '') end--;
  return [...lines.slice(0, start), table, ...lines.slice(end)].join('\n').replace(/\s*$/, '\n');
}

/** Writes the agent's server entry, keeping the rest of the file. */
export function writeServer(t: SetupTarget): SetupResult['action'] {
  const entry: Record<string, unknown> = { ...(t.extra?.type ? { type: t.extra.type } : {}), command: t.command, args: t.args, ...Object.fromEntries(Object.entries(t.extra ?? {}).filter(([k]) => k !== 'type')) };
  const existed = existsSync(t.file);
  const before = existed ? readFileSync(t.file, 'utf8') : '';
  let after: string;
  if (t.format === 'toml') {
    after = withTomlServer(before, entry);
  } else {
    let json: Record<string, unknown> = {};
    if (before.trim()) {
      try { json = JSON.parse(before) as Record<string, unknown>; } catch {
        throw new Error(`${t.file} isn't valid JSON (comments aren't supported), so it was left alone. Add this under "${t.key}": "${SERVER_NAME}": ${JSON.stringify(entry)}`);
      }
    }
    const servers = (json[t.key!] && typeof json[t.key!] === 'object' ? json[t.key!] : {}) as Record<string, unknown>;
    json[t.key!] = { ...servers, [SERVER_NAME]: entry };
    after = `${JSON.stringify(json, null, 2)}\n`;
  }
  if (after === before) return 'unchanged';
  mkdirSync(path.dirname(t.file), { recursive: true });
  writeFileSync(t.file, after);
  return existed ? 'updated' : 'created';
}

/** Copies the running bridge to the shared place, when it is the one-file bundle. Returns where agents should run it from. */
export function installBridge(running: string, home: string, bundled: boolean): { file: string; copied: boolean } {
  // Run from the monorepo (dist/cli.js needs node_modules): point agents at it as it is.
  if (!bundled) return { file: running, copied: false };
  const file = path.join(home, BIN_DIR, BIN_FILE);
  const same = existsSync(file) && realpathSync(file) === realpathSync(running);
  if (same) return { file, copied: false };
  const changed = !existsSync(file) || !readFileSync(file).equals(readFileSync(running));
  if (changed) {
    mkdirSync(path.dirname(file), { recursive: true });
    copyFileSync(running, file);
  }
  return { file, copied: changed };
}

export function runSetup(agent: string, opts: { root: string; running: string; bundled: boolean; home?: string }): SetupResult {
  if (!(SETUP_AGENTS as readonly string[]).includes(agent)) {
    throw new Error(`setup knows ${SETUP_AGENTS.join(', ')}. Claude Code uses the agentic-ui plugin instead; for another MCP client, add this server yourself: node ~/.agentic-ui/bin/bridge.mjs mcp --agent mcp`);
  }
  const home = opts.home ?? homedir();
  const bridge = installBridge(opts.running, home, opts.bundled);
  const target = setupTarget(agent as SetupAgent, { home, root: opts.root, bin: bridge.file });
  // Run from the monorepo, editors get the real path too: ${userHome} would point at nothing.
  if (!opts.bundled && target.project) target.args[0] = bridge.file;
  return { target, action: writeServer(target), bridge };
}

export function setupReport(r: SetupResult): string {
  const t = r.target;
  const where = t.project ? `this project's ${path.basename(path.dirname(t.file))}/${path.basename(t.file)}` : t.file;
  const lines = [
    `${t.label}: ${r.action === 'unchanged' ? 'already set up in' : `${r.action}`} ${where}.`,
    r.bridge.copied ? `The bridge is at ${r.bridge.file}; run setup again to update it.` : '',
    '',
    'Next:',
    `  1. Restart ${t.label}, so it starts the agentic-ui server.`,
    `  2. Pair the Chrome extension: ask ${t.label} to "pair the extension", or run node ${r.bridge.file} pair in the project.`,
    `  3. Ask ${t.label} to "fix my UI notes". New notes don't arrive on their own: say "keep going" and it will watch for more.`,
  ];
  if (t.project) lines.push('', `${path.basename(path.dirname(t.file))}/${path.basename(t.file)} uses \${userHome}, so teammates can share it: each runs setup once to get their own copy of the bridge.`);
  return lines.filter((l, i) => l !== '' || lines[i - 1] !== '').join('\n');
}
