// Builds the Chrome extension into dist/ (or dist-test/ with --test, dist-firefox/ with --firefox).
// Every workspace package is bundled from source: Manifest V3 can't load remote code.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import * as esbuild from 'esbuild';

const here = import.meta.dirname;
const test = process.argv.includes('--test');
const zip = process.argv.includes('--zip');
const firefox = process.argv.includes('--firefox');
const out = path.join(here, test ? 'dist-test' : firefox ? 'dist-firefox' : 'dist');
/** Firefox's add-on ID. Never change it: AMO ties the listing and every update to it. */
const GECKO_ID = '{4f6b8a2e-7c1d-4e9a-b3f5-2d8c6e0a9b17}';

const SOURCES = {
  '@agentic-ui/core': '../core/src/index.ts',
  '@agentic-ui/toolbar': '../toolbar/src/index.ts',
  '@agentic-ui/adapter-react': '../adapter-react/src/index.ts',
  '@agentic-ui/adapter-react/sourcemap': '../adapter-react/src/sourcemap.ts',
  '@agentic-ui/adapter-attributes': '../adapter-attributes/src/index.ts',
  '@agentic-ui/adapter-vue': '../adapter-vue/src/index.ts',
  '@agentic-ui/adapter-svelte': '../adapter-svelte/src/index.ts',
  '@agentic-ui/adapter-angular': '../adapter-angular/src/index.ts',
  '@agentic-ui/handler-clipboard': '../handler-clipboard/src/index.ts',
  '@agentic-ui/handler-mcp': '../handler-mcp/src/index.ts',
  '@agentic-ui/handler-jira': '../handler-jira/src/index.ts',
  '@agentic-ui/handler-azure-devops': '../handler-azure-devops/src/index.ts',
  '@agentic-ui/handler-slack': '../handler-slack/src/index.ts',
  '@agentic-ui/handler-github': '../handler-github/src/index.ts',
  '@agentic-ui/handler-gitlab': '../handler-gitlab/src/index.ts',
  '@agentic-ui/handler-linear': '../handler-linear/src/index.ts',
  '@agentic-ui/handler-clickup': '../handler-clickup/src/index.ts',
};

const fromSource = {
  name: 'workspace-sources',
  setup(build) {
    build.onResolve({ filter: /^@agentic-ui\// }, (args) => {
      const file = SOURCES[args.path];
      if (!file) return { errors: [{ text: `${args.path} is not bundled into the extension` }] };
      return { path: path.join(here, file) };
    });
  },
};

rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, 'icons'), { recursive: true });

const common = {
  bundle: true,
  target: firefox ? 'firefox140' : 'chrome116',
  sourcemap: test ? 'inline' : false,
  minify: !test,
  legalComments: 'none',
  define: { __TEST__: String(test), __FIREFOX__: String(firefox) },
  plugins: [fromSource],
  logLevel: 'warning',
};

await Promise.all([
  // Content scripts are classic scripts: IIFE.
  esbuild.build({ ...common, entryPoints: { content: 'src/content.ts', main: 'src/main.ts' }, format: 'iife', outdir: out }),
  // The service worker and extension pages are ES modules.
  // The replay player: loaded by the flow page, and inlined into flow-replay.html.
  esbuild.build({ ...common, entryPoints: { 'replay-player': 'src/replay/player.ts' }, format: 'iife', outdir: out, loader: { '.css': 'text' } }),
  esbuild.build({ ...common, entryPoints: { background: 'src/background.ts', sidepanel: 'src/sidepanel.ts', options: 'src/options.ts', export: 'src/export.ts', ...(firefox ? {} : { offscreen: 'src/offscreen.ts' }), flow: 'src/flow-page.ts' }, format: 'esm', outdir: out }),
]);

cpSync(path.join(here, 'static'), out, { recursive: true, filter: (f) => !(firefox && path.basename(f) === 'offscreen.html') });
mkdirSync(path.join(out, 'licenses'), { recursive: true });
// rrweb (the replay recorder and player) is MIT; its packages ship without the license file.
writeFileSync(path.join(out, 'licenses', 'rrweb-LICENSE.txt'), `rrweb, @rrweb/record and rrweb-player (https://github.com/rrweb-io/rrweb)

MIT License

Copyright (c) 2018 Contributors (https://github.com/rrweb-io/rrweb/graphs/contributors) and SmartX Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`);
const manifest = JSON.parse(readFileSync(path.join(here, 'static/manifest.json'), 'utf8'));
if (test) {
  // Tests can't click the toolbar icon, so the test build gets the access a click would grant.
  manifest.name += ' (test)';
  manifest.host_permissions = ['<all_urls>'];
}
if (firefox) forFirefox(manifest);
writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

for (const size of [16, 32, 48, 128]) writeFileSync(path.join(out, 'icons', `${size}.png`), icon(size));

if (zip) {
  const file = path.join(here, `agentic-ui-extension-${manifest.version}${firefox ? '-firefox' : ''}.zip`);
  rmSync(file, { force: true });
  execFileSync('zip', ['-qr', file, '.'], { cwd: out });
  console.log(`wrote ${path.relative(process.cwd(), file)}`);
  if (firefox) {
    // AMO reviewers rebuild bundled code from source, so the repo goes with it (see FIREFOX.md).
    const src = path.join(here, `agentic-ui-extension-${manifest.version}-firefox-source.zip`);
    rmSync(src, { force: true });
    const root = path.join(here, '../..');
    // The tracked files as they are now, uncommitted edits included (untracked files are left out).
    const tree = execFileSync('git', ['stash', 'create'], { cwd: root, encoding: 'utf8' }).trim() || 'HEAD';
    execFileSync('git', ['archive', '--format=zip', '-o', src, tree], { cwd: root });
    console.log(`wrote ${path.relative(process.cwd(), src)}`);
  }
}

/** Firefox: an event page instead of a service worker, a sidebar instead of the side panel, no recording or offscreen. */
function forFirefox(m) {
  delete m.minimum_chrome_version;
  m.background = { scripts: ['background.js'], type: 'module' };
  m.permissions = m.permissions.filter((p) => !['sidePanel', 'tabCapture', 'offscreen'].includes(p));
  m.sidebar_action = { default_panel: m.side_panel.default_path, default_title: 'Agentic UI notes', default_icon: m.icons, open_at_install: false };
  delete m.side_panel;
  m.options_ui = { page: m.options_page, open_in_tab: true };
  // Firefox opens its sidebar from a shortcut the extension handles, not from the page's Notes button.
  m.commands['show-notes'] = { suggested_key: { default: 'Alt+Shift+N' }, description: 'Open the notes sidebar for this page' };
  delete m.options_page;
  m.browser_specific_settings = {
    gecko: {
      id: GECKO_ID,
      // 140 (142 on Android): the first versions with data_collection_permissions.
      strict_min_version: '140.0',
      // Notes carry page content (text, screenshots, element details) to the tracker the user sends them to.
      data_collection_permissions: { required: ['websiteContent'] },
    },
    gecko_android: { strict_min_version: '142.0' },
  };
}
console.log(`built ${path.relative(process.cwd(), out)}${test ? ' (test)' : ''}`);

// ---- Icon: a pin-shaped note marker on a rounded square, drawn without image libraries ----

function icon(size) {
  const px = Buffer.alloc(size * size * 4);
  const r = size * 0.22; // corner radius
  const inRounded = (x, y) => {
    const cx = Math.min(Math.max(x, r), size - r), cy = Math.min(Math.max(y, r), size - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  // The pin: a circle with a square bottom-left corner, like the toolbar's pins.
  const pc = size * 0.5, pr = size * 0.24;
  const inPin = (x, y) => {
    const dx = x - pc, dy = y - pc;
    if (dx <= 0 && dy >= 0) return dx >= -pr && dy <= pr;
    return dx * dx + dy * dy <= pr * pr;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 4x supersampling for smooth edges.
      let bg = 0, pin = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
        const fx = x + (sx + 0.5) / 4, fy = y + (sy + 0.5) / 4;
        if (inRounded(fx, fy)) { bg++; if (inPin(fx, fy)) pin++; }
      }
      const i = (y * size + x) * 4;
      const a = bg / 16, p = bg ? pin / bg : 0;
      px[i] = Math.round(0x64 + (0xff - 0x64) * p);
      px[i + 1] = Math.round(0x57 + (0xff - 0x57) * p);
      px[i + 2] = Math.round(0xf9 + (0xff - 0xf9) * p);
      px[i + 3] = Math.round(255 * a);
    }
  }
  return png(size, size, px);
}

function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

if (!existsSync(path.join(out, 'background.js'))) process.exit(1);
