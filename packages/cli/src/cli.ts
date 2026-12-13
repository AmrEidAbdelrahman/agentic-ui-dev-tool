#!/usr/bin/env node
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InitError } from './detect.js';
import { runInit, type InitResult } from './init.js';

const HELP = `agentic-ui <command>

Commands:
  init [--skip-install] [--wire] [--extension] [--cursor]
                          Set up the toolbar and the Claude Code bridge in this app.
                          --wire: hook the toolbar in even if Docker keeps node_modules
                          in a volume (after installing the packages in the container)
                          --extension: for the Chrome extension; installs only the
                          bridge and adds no code to the app
                          --cursor: also connect Cursor (.cursor/mcp.json); done
                          anyway when the project has a .cursor folder
  pair                    Print a code that pairs the Chrome extension with this
                          project's bridge
  bridge <command>        Run the bridge: daemon | mcp | stop | config | pair

Run init in your app's folder (the one with package.json).`;

function report(r: InitResult): void {
  const { project } = r;
  const name = project.framework === 'vite' ? 'Vite + React' : project.framework === 'next' ? 'Next.js App Router' : 'web';
  console.log(`\nAgentic UI Dev Tool: set up a ${name} app in ${project.appDir}${r.extension ? ' for the Chrome extension' : ''}\n`);
  for (const c of r.changes) {
    console.log(`  ${c.action.padEnd(9)} ${c.file}${c.note ? `  (${c.note})` : ''}`);
  }
  if (r.manual.length > 0) {
    console.log('\nTo do by hand:');
    for (const m of r.manual) console.log(`  - ${m}`);
  }
  const rootNote = project.root === project.appDir ? 'this folder' : project.root;
  if (r.extension) {
    console.log(`
Next:
  1. Open Claude Code in ${rootNote} and approve the "agentic-ui" MCP server when asked.
  2. Run \`npx @agentic-ui/cli pair\` and enter the code in the extension's settings.
  3. On your app's localhost page, click the extension, annotate, and click "Send to Claude Code".
     Then ask Claude to "fix the pending annotations".
`);
    return;
  }
  if (!r.wired) {
    console.log('\nThe toolbar is not hooked into the app yet: do the steps above, then run init again.\n');
    return;
  }
  console.log(`
Next:
  1. Restart your dev server so it reads .env.development.local.
  2. Open Claude Code in ${rootNote} and approve the "agentic-ui" MCP server when asked.
  3. In your app, press Alt+Shift+A, click an element and write a note.
     Click "Send to Claude Code", then ask Claude to "fix the pending annotations".
`);
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'init') {
    report(await runInit({
      cwd: process.cwd(), install: !rest.includes('--skip-install'), wire: rest.includes('--wire'), extension: rest.includes('--extension'), cursor: rest.includes('--cursor'),
    }));
    return;
  }
  if (cmd === 'bridge' || cmd === 'pair') {
    const bridgeIndex = fileURLToPath(import.meta.resolve('@agentic-ui/bridge'));
    const bridgeCli = path.join(path.dirname(bridgeIndex), 'cli.js');
    const child = spawn(process.execPath, [bridgeCli, ...(cmd === 'pair' ? ['pair', ...rest] : rest)], { stdio: 'inherit' });
    child.on('exit', (code) => process.exit(code ?? 0));
    return;
  }
  console.log(HELP);
  process.exitCode = cmd === undefined || cmd === '--help' || cmd === '-h' ? 0 : 1;
}

main().catch((err: unknown) => {
  console.error(`agentic-ui: ${err instanceof InitError ? err.message : err instanceof Error ? err.stack : String(err)}`);
  process.exit(1);
});
