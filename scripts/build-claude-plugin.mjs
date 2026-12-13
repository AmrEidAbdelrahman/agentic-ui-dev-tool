// Builds the runtime files of the agentic-ui Claude Code plugin, which lives in its own repository
// (default ../claude-plugin next to this repo; pass another path as the first argument):
//   server/bridge.mjs                     the bridge (MCP server, channel and daemon) as one file, no npm install
//   skills/fix-ui-annotations/SKILL.md    the same skill `agentic-ui init` writes
//   package.json                          a bin, so other agents can run `npx -y github:<repo> setup <agent>`
// Commit and push them from the plugin repository, and bump "version" in its plugin.json.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] ?? path.join(repo, '../claude-plugin'));
if (!existsSync(path.join(out, '.claude-plugin/plugin.json'))) {
  console.error(`${out} isn't the plugin repository (no .claude-plugin/plugin.json). Pass its path: pnpm build:plugin <path>`);
  process.exit(1);
}

rmSync(path.join(out, 'server'), { recursive: true, force: true });
await build({
  entryPoints: [path.join(repo, 'packages/bridge/src/cli.ts')],
  absWorkingDir: repo, // keeps the bundle's path comments the same wherever the script runs from
  outfile: path.join(out, 'server/bridge.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  // Some dependencies are CommonJS and call require(); give the ESM bundle one.
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
  // `setup` copies this one file for other agents (Codex, Cursor…) to run.
  define: { __AGENTIC_UI_BUNDLE__: 'true' },
});

// Lets other agents fetch and run the bridge without npm: npx -y github:<owner>/<plugin repo> setup codex
const pluginJson = JSON.parse(readFileSync(path.join(out, '.claude-plugin/plugin.json'), 'utf8'));
writeFileSync(path.join(out, 'package.json'), `${JSON.stringify({
  name: 'agentic-ui-plugin',
  version: pluginJson.version,
  private: true,
  description: 'The agentic-ui bridge: Claude Code plugin, and `npx -y github:<this repo> setup <agent>` for Codex, Grok Build, Gemini CLI, Cursor and Copilot.',
  type: 'module',
  bin: { 'agentic-ui-bridge': 'server/bridge.mjs' },
  engines: { node: '>=20' },
  license: 'MIT',
}, null, 2)}\n`);

const tmp = path.join(tmpdir(), `agentic-ui-templates-${process.pid}.mjs`);
await build({ entryPoints: [path.join(repo, 'packages/cli/src/templates.ts')], outfile: tmp, bundle: true, platform: 'node', format: 'esm', logLevel: 'warning', external: ['@agentic-ui/*'] });
const { SKILL, MARKER } = await import(pathToFileURL(tmp).href);
rmSync(tmp);
const skillDir = path.join(out, 'skills/fix-ui-annotations');
mkdirSync(skillDir, { recursive: true });
writeFileSync(path.join(skillDir, 'SKILL.md'), SKILL.replace(MARKER, 'Part of the agentic-ui Claude Code plugin'));

const size = readFileSync(path.join(out, 'server/bridge.mjs')).length;
console.log(`built ${out}/server/bridge.mjs (${Math.round(size / 1024)} KB) and skills/fix-ui-annotations/SKILL.md`);
