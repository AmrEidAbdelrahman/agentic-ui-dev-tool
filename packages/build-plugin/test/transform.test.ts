import { describe, expect, it } from 'vitest';
import { transformSource, shouldTransform } from '../src/transform.js';
import { loaderOptions, webpackRule } from '../src/webpack.js';
import { withAgenticSource } from '../src/next.js';
import loader from '../src/loader.js';

const root = '/repo';
const run = (code: string, file = '/repo/src/ui/Button.tsx', extra = {}) => transformSource(code, file, { root, ...extra })?.code;

describe('transformSource', () => {
  it('tags host elements with file:line:col and the enclosing component', () => {
    const out = run(['export function Button() {', '  return <button className="b"><span>Hi</span></button>;', '}'].join('\n'));
    expect(out).toContain('<button data-source="src/ui/Button.tsx:2:10" data-component="Button" className="b">');
    expect(out).toContain('<span data-source="src/ui/Button.tsx:2:32" data-component="Button">');
  });

  it('leaves components, fragments and member tags alone', () => {
    const out = run('export const Page = () => <><Card /><motion.div /><div /></>;', '/repo/src/Page.tsx')!;
    expect(out).toContain('<Card />');
    expect(out).toContain('<motion.div />');
    expect(out).toContain('<div data-source="src/Page.tsx:1:51" data-component="Page" />');
  });

  it('names arrow, memo and forwardRef components from their variable', () => {
    const out = run([
      'const Card = memo(forwardRef((p, ref) => <article ref={ref} />));',
      'const List = ({ items }) => <ul>{items.map((i) => <li key={i} />)}</ul>;',
      'const Typed = (() => <i />) as FC;',
    ].join('\n'), '/repo/src/x.tsx')!;
    expect(out).toContain('<article data-source="src/x.tsx:1:42" data-component="Card"');
    expect(out).toContain('<li data-source="src/x.tsx:2:51" data-component="List"');
    expect(out).toContain('<i data-source="src/x.tsx:3:22" data-component="Typed"');
  });

  it('omits data-component outside a component and keeps attributes already written', () => {
    const out = run('const el = <p data-source="hand.tsx:1" />; function Foo() { return <b data-component="Bar" /> }', '/repo/a.jsx')!;
    expect(out).toContain('<p data-source="hand.tsx:1" />');
    expect(out).toContain('<b data-source="a.jsx:1:68" data-component="Bar" />');
  });

  it('can rename or drop the attributes', () => {
    const out = run('function A() { return <div /> }', '/repo/A.jsx', { sourceAttribute: 'data-src', componentAttribute: false });
    expect(out).toBe('function A() { return <div data-src="A.jsx:1:23" /> }');
  });

  it('returns null for files without JSX or that fail to parse', () => {
    expect(run('export const x = 1;')).toBeUndefined();
    expect(run('const a = <div', '/repo/a.tsx')).toBeUndefined();
    expect(transformSource('const a = <T,>(x: T) => x;', '/repo/a.ts', { root })).toBeNull();
  });

  it('escapes quotes in paths and emits a source map', () => {
    const r = transformSource('const A = () => <div />;', '/repo/we"ird/A.jsx', { root })!;
    expect(r.code).toContain('data-source="we&quot;ird/A.jsx:1:17"');
    expect(r.map.sources).toEqual(['/repo/we"ird/A.jsx']);
  });
});

describe('shouldTransform', () => {
  it('takes jsx, tsx and js, skips node_modules, virtual ids and .ts', () => {
    expect(shouldTransform('/r/src/App.tsx?v=1')).toBe(true);
    expect(shouldTransform('/r/src/App.js')).toBe(true);
    expect(shouldTransform('/r/src/util.ts')).toBe(false);
    expect(shouldTransform('/r/node_modules/x/App.jsx')).toBe(false);
    expect(shouldTransform('\0virtual.jsx')).toBe(false);
  });

  it('takes .vue and .svelte files but not their per-block requests', () => {
    expect(shouldTransform('/r/src/App.vue')).toBe(true);
    expect(shouldTransform('/r/src/App.svelte?t=1')).toBe(true);
    expect(shouldTransform('/r/src/App.vue?vue&type=style&index=0&lang.css')).toBe(false);
    expect(shouldTransform('/r/src/App.svelte?svelte&type=style&lang.css')).toBe(false);
  });
});

// The compilers come from the app, so these run against the fixtures' installs.
const fixtures = new URL('../../../fixtures/', import.meta.url).pathname;

describe('Vue and Svelte templates', () => {
  it('tags plain elements in a .vue template, leaving components, slots and script alone', () => {
    const vueRoot = `${fixtures}vite-vue`;
    const code = [
      '<script setup lang="ts">',
      "const el = '<div>';",
      '</script>',
      '<template>',
      '  <section class="x">',
      '    <BaseButton>Go</BaseButton>',
      '    <slot />',
      '    <template v-if="a"><span data-source="kept">x</span></template>',
      '  </section>',
      '</template>',
      '<style>.x > div { color: red }</style>',
    ].join('\n');
    expect(transformSource(code, `${vueRoot}/src/ui/Panel.vue`, { root: vueRoot })?.code).toBe(code
      .replace('<section class', '<section data-source="src/ui/Panel.vue:5:3" data-component="Panel" class')
      .replace('<span data-source="kept">', '<span data-component="Panel" data-source="kept">'));
  });

  it('skips .vue templates in another language', () => {
    const vueRoot = `${fixtures}vite-vue`;
    expect(transformSource('<template lang="pug">\ndiv hi\n</template>', `${vueRoot}/src/A.vue`, { root: vueRoot })).toBeNull();
  });

  it('tags elements in .svelte markup, not components, head or script', () => {
    const svelteRoot = `${fixtures}vite-svelte`;
    const code = [
      '<script lang="ts">',
      "  let html: string = '<b>';",
      '</script>',
      '<svelte:head><title>T</title></svelte:head>',
      '{#if true}',
      '  <div class="card"><Button /></div>',
      '{/if}',
    ].join('\n');
    expect(transformSource(code, `${svelteRoot}/src/routes/+page.svelte`, { root: svelteRoot })?.code).toBe(
      code.replace('<div class', '<div data-source="src/routes/+page.svelte:6:3" data-component="+page" class'),
    );
  });

});

describe('loader', () => {
  it('transforms through the webpack loader context', () => {
    let result: unknown[] = [];
    loader.call(
      { resourcePath: '/repo/src/A.tsx', getOptions: () => loaderOptions({ root }), callback: (...a: unknown[]) => { result = a; } },
      'export default function A() { return <main /> }',
    );
    expect(result[0]).toBeNull();
    expect(result[1]).toContain('<main data-source="src/A.tsx:1:38" data-component="A" />');
  });
});

describe('withAgenticSource', () => {
  it('adds a pre rule to webpack builds, not dev, and keeps the user webpack hook', () => {
    const cfg = withAgenticSource({ webpack: (c) => ({ ...c, touched: true }) });
    const prod = cfg.webpack!({ module: { rules: [] } }, { dev: false, dir: '/app' });
    expect(prod.touched).toBe(true);
    expect((prod.module!.rules![0] as ReturnType<typeof webpackRule>).enforce).toBe('pre');
    expect((prod.module!.rules![0] as ReturnType<typeof webpackRule>).use[0]!.options.root).toBe('/app');
    const dev = cfg.webpack!({ module: { rules: [] } }, { dev: true, dir: '/app' });
    expect(dev.module!.rules).toHaveLength(0);
  });

  it('adds Turbopack rules that skip node_modules and next dev, merging existing ones', () => {
    const cfg = withAgenticSource({ turbopack: { rules: { '*.tsx': { loaders: ['x'] } } } });
    const tsx = cfg.turbopack!.rules!['*.tsx'] as Array<{ condition?: unknown }>;
    expect(tsx).toHaveLength(2);
    expect(tsx[0]!.condition).toEqual({ all: [{ not: 'foreign' }, { not: 'development' }] });
    expect(cfg.turbopack!.rules!['*.jsx']).toBeDefined();
  });

  it('returns the config untouched when disabled', () => {
    const base = { reactStrictMode: true };
    expect(withAgenticSource(base, { enabled: false })).toBe(base);
  });
});
