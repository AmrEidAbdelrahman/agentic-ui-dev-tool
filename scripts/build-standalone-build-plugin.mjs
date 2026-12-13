// Builds @agentic-ui/build-plugin into its own repository (github.com/AmrEidAbdelrahman/agentic-ui-build), so apps can install it from git:
//   npm i -D github:AmrEidAbdelrahman/agentic-ui-build
// Default output is ../agentic-ui-build-plugin next to this repo; pass another path as the first argument.
// The built dist/ is committed there (npm doesn't build git dependencies that have no prepare script).
// Commit and push from that repository after bumping "version" in packages/build-plugin/package.json.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = path.join(repo, 'packages/build-plugin');
const out = path.resolve(process.argv[2] ?? path.join(repo, '../agentic-ui-build-plugin'));

execFileSync('corepack', ['pnpm', 'build'], { cwd: pkgDir, stdio: 'inherit' });

mkdirSync(out, { recursive: true });
rmSync(path.join(out, 'dist'), { recursive: true, force: true });
cpSync(path.join(pkgDir, 'dist'), path.join(out, 'dist'), { recursive: true });
cpSync(path.join(pkgDir, 'README.md'), path.join(out, 'README.md'));
cpSync(path.join(repo, 'LICENSE'), path.join(out, 'LICENSE'));
if (!existsSync(path.join(out, '.gitignore'))) writeFileSync(path.join(out, '.gitignore'), 'node_modules/\n');

// The workspace package.json without build scripts or dev dependencies: the standalone repo only ships dist/.
const pkg = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
delete pkg.scripts;
delete pkg.devDependencies;
pkg.repository = { type: 'git', url: 'git+https://github.com/AmrEidAbdelrahman/agentic-ui-build.git' };
writeFileSync(path.join(out, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);

console.log(`built ${out} (version ${pkg.version})`);
