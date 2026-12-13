import { describe, expect, it } from 'vitest';
import { SourceMapConsumer, SourceMapGenerator } from 'source-map-js';
import { decodeDataUrl, extractSourceMappingUrl, parseSourceMap } from '../src/sourcemap.js';
import { parseStack, isServerFrame, serverFrameFile } from '../src/stack.js';
import { isLibraryPath, toProjectPath } from '../src/paths.js';
import { ScriptMaps, StackResolver } from '../src/resolver.js';

function randomMap(seed: number) {
  let s = seed;
  const rand = (n: number) => ((s = (s * 1103515245 + 12345) % 2 ** 31) % n);
  const gen = new SourceMapGenerator({ file: 'out.js' });
  for (let line = 1; line <= 60; line++) {
    let col = 0;
    for (let k = 0; k < 1 + rand(8); k++) {
      col += 1 + rand(40);
      gen.addMapping({
        generated: { line, column: col },
        original: { line: 1 + rand(500), column: rand(120) },
        source: `src/file${rand(4)}.tsx`,
      });
    }
  }
  return JSON.parse(gen.toString());
}

describe('sourcemap', () => {
  it('matches source-map-js on random maps', () => {
    for (const seed of [1, 7, 42]) {
      const raw = randomMap(seed);
      const ours = parseSourceMap(raw, 'http://localhost:5173/assets/out.js');
      const oracle = new SourceMapConsumer(raw);
      for (let line = 1; line <= 61; line++) {
        for (let column = 1; column <= 300; column += 7) {
          const want = oracle.originalPositionFor({ line, column: column - 1 });
          const got = ours.originalPositionFor(line, column);
          if (!want.source) expect(got).toBeNull();
          else expect(got).toEqual({
            source: `http://localhost:5173/assets/${want.source}`,
            line: want.line,
            column: want.column! + 1,
          });
        }
      }
    }
  });

  it('reads index maps with sections', () => {
    const a = randomMap(3);
    const b = randomMap(5);
    const index = { version: 3, sections: [{ offset: { line: 0, column: 0 }, map: a }, { offset: { line: 100, column: 10 }, map: b }] };
    const ours = parseSourceMap(index, 'file:///proj/.next/chunk.js');
    const ob = new SourceMapConsumer(b);
    const want = ob.originalPositionFor({ line: 3, column: 20 });
    expect(ours.originalPositionFor(103, 21)).toEqual({ source: `file:///proj/.next/${want.source}`, line: want.line, column: want.column! + 1 });
  });

  it('extracts the last sourceMappingURL and decodes data urls', () => {
    const code = 'x\n//# sourceMappingURL=old.map\ny\n//# sourceMappingURL=data:application/json;base64,eyJhIjoiw6kifQ==\n';
    const ref = extractSourceMappingUrl(code)!;
    expect(JSON.parse(decodeDataUrl(ref))).toEqual({ a: 'é' });
  });
});

describe('parseStack', () => {
  it('keeps frames between the JSX call and the render start', () => {
    const stack = [
      'Error: react-stack-top-frame',
      '    at exports.jsxDEV (http://localhost:5119/node_modules/.vite/deps/react_jsx-dev-runtime.js:250:30)',
      '    at FilterPanel (http://localhost:5119/src/FilterPanel.tsx?t=123:22:7)',
      '    at Object.react_stack_bottom_frame (http://localhost:5119/node_modules/.vite/deps/react-dom_client.js:1:1)',
      '    at renderWithHooks (http://localhost:5119/node_modules/.vite/deps/react-dom_client.js:2:2)',
    ].join('\n');
    expect(parseStack(stack)).toEqual([{ fn: 'FilterPanel', url: 'http://localhost:5119/src/FilterPanel.tsx?t=123', line: 22, column: 7 }]);
  });

  it('parses Firefox frames and Server Component urls', () => {
    expect(parseStack('Button@http://localhost:3000/a.js:4:9')).toEqual([{ fn: 'Button', url: 'http://localhost:3000/a.js', line: 4, column: 9 }]);
    const url = 'about://React/Server/file:///p/.next/server/chunk.js?3';
    expect(isServerFrame(url)).toBe(true);
    expect(serverFrameFile(url)).toBe('file:///p/.next/server/chunk.js');
  });
});

describe('paths', () => {
  it.each([
    ['http://localhost:5173/src/ui/Button.tsx?t=1', 'src/ui/Button.tsx'],
    ['http://localhost:5173/@fs/home/me/repo/packages/ui/src/Button.tsx', 'src/Button.tsx'],
    ['turbopack:///[project]/apps/web/src/ui/Button.tsx', 'apps/web/src/ui/Button.tsx'],
    ['webpack://_N_E/./src/ui/Button.tsx', 'src/ui/Button.tsx'],
    ['file:///home/me/src/shop/app/orders/page.tsx', 'src/shop/app/orders/page.tsx'],
    ['/home/me/proj/node_modules/@mui/material/Button.js', 'node_modules/@mui/material/Button.js'],
    // A project folder that shares a marker's name.
    ['/home/me/app/src/pages/Orders.vue', 'src/pages/Orders.vue'],
    ['/home/me/app/components/Card.tsx', 'components/Card.tsx'],
    ['/Users/me/app/app/orders/page.tsx', 'app/orders/page.tsx'],
    ['/home/me/proj/app/orders/page.tsx', 'app/orders/page.tsx'],
  ])('%s -> %s', (input, want) => {
    expect(toProjectPath(input, { origin: 'http://localhost:5173' })).toBe(want);
  });

  it('uses the project root when known', () => {
    expect(toProjectPath('file:///home/me/src/shop/app/page.tsx', { projectRoot: '/home/me/src/shop' })).toBe('app/page.tsx');
  });

  it('recognises library code', () => {
    expect(isLibraryPath('node_modules/next/dist/client/app-router.js')).toBe(true);
    expect(isLibraryPath('[turbopack]/browser/runtime.ts')).toBe(true);
    expect(isLibraryPath('src/ui/Button.tsx')).toBe(false);
  });
});

describe('StackResolver', () => {
  const appMap = { version: 3, sources: ['Button.tsx'], mappings: 'AAAA;AACA,UAAU' };
  const libMap = { version: 3, sources: ['../../node_modules/next/dist/x.js'], mappings: 'AAAA' };
  const files: Record<string, string> = {
    'http://localhost:3000/src/ui/Button.tsx': `code\n//# sourceMappingURL=data:application/json;base64,${btoa(JSON.stringify(appMap))}`,
    'http://localhost:3000/_next/static/chunks/lib.js': 'code\n//# sourceMappingURL=lib.js.map',
    'http://localhost:3000/_next/static/chunks/lib.js.map': JSON.stringify(libMap),
  };
  const fetchText = async (url: string) => ({ ok: url in files, text: async () => files[url] ?? '' });
  const paths = { origin: 'http://localhost:3000' };

  it('skips library frames and returns the first app frame', async () => {
    const r = new StackResolver(new ScriptMaps(fetchText), paths);
    const stack = 'Error\n    at fake (http://localhost:3000/_next/static/chunks/lib.js:1:1)\n    at Button (http://localhost:3000/src/ui/Button.tsx:2:12)';
    expect(await r.firstAppFrame(stack)).toEqual({ file: 'src/ui/Button.tsx', line: 2, column: 11 });
  });

  it("returns 'library' when every frame is dependency code, null when nothing resolves", async () => {
    const r = new StackResolver(new ScriptMaps(fetchText), paths);
    expect(await r.firstAppFrame('Error\n    at x (http://localhost:3000/_next/static/chunks/lib.js:1:1)')).toBe('library');
    expect(await r.firstAppFrame('Error\n    at x (http://localhost:3000/missing.js:1:1)')).toBeNull();
  });

  it('sends Server Component frames to the resolver', async () => {
    const seen: string[] = [];
    const r = new StackResolver(new ScriptMaps(fetchText), paths, async (frames) => {
      seen.push(...frames.map((f) => f.url));
      return [{ file: 'file:///home/me/shop/app/orders/page.tsx', line: 8, column: 6 }];
    });
    const stack = 'Error\n    at OrdersRoute (about://React/Server/file:///home/me/shop/.next/c.js?0:53:425)';
    expect(await r.firstAppFrame(stack)).toEqual({ file: 'app/orders/page.tsx', line: 8, column: 6 });
    expect(seen).toEqual(['about://React/Server/file:///home/me/shop/.next/c.js?0']);
  });
});
