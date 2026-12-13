// Tags host elements in Vue and Svelte templates. Each file is parsed with the
// compiler the app already has (vue/compiler-sfc, svelte/compiler), loaded from
// the project root, so this package doesn't pull in either framework.

import { createRequire } from 'node:module';
import { join } from 'node:path';
import MagicString from 'magic-string';

export interface TemplateTag {
  /** Offset just after the tag name, where attributes go. */
  insertAt: number;
  /** Offset of the `<`, for line and column. */
  start: number;
  /** Attribute names already on the element. */
  attributes: string[];
}

type Loader = (name: string) => unknown;
const loaders = new Map<string, Loader>();

function loaderFor(root: string): Loader {
  let load = loaders.get(root);
  if (!load) {
    const fromRoot = createRequire(join(root, 'package.json'));
    load = (name) => {
      try { return fromRoot(name); } catch { return null; }
    };
    loaders.set(root, load);
  }
  return load;
}

interface VueNode { type: number; tag?: string; tagType?: number; loc: { start: { offset: number } }; props?: Array<{ type: number; name: string }>; children?: VueNode[] }
interface VueSfc { parse(src: string, opts: { filename: string }): { descriptor: { template: { lang?: string; ast?: VueNode } | null }; errors: unknown[] } }

/** Host elements in a .vue file's template. `null` when it can't be parsed. */
export function vueTags(code: string, file: string, root: string): TemplateTag[] | null {
  const sfc = loaderFor(root)('vue/compiler-sfc') as VueSfc | null;
  if (!sfc) return null;
  let template;
  try {
    const { descriptor, errors } = sfc.parse(code, { filename: file });
    if (errors.length > 0) return null;
    template = descriptor.template;
  } catch {
    return null;
  }
  if (!template?.ast || (template.lang && template.lang !== 'html')) return null; // pug and friends

  const tags: TemplateTag[] = [];
  const visit = (node: VueNode, top: boolean): void => {
    // type 1 is an element; tagType 0 a plain one (1 component, 2 <slot>, 3 <template>).
    if (!top && node.type === 1 && node.tagType === 0 && node.tag) {
      const start = node.loc.start.offset;
      tags.push({
        start,
        insertAt: start + 1 + node.tag.length,
        // type 6 is a static attribute (`data-source="x"`); bound ones (`:data-source`) are directives.
        attributes: (node.props ?? []).filter((p) => p.type === 6).map((p) => p.name),
      });
    }
    for (const child of node.children ?? []) visit(child, false);
  };
  visit(template.ast, true);
  return tags;
}

interface SvelteNode { type?: string; name?: string; start?: number; attributes?: Array<{ type: string; name: string }>; [key: string]: unknown }
interface SvelteCompiler { parse(src: string, opts?: { modern?: boolean }): SvelteNode }

/** Host elements in a .svelte file's markup. `null` when it can't be parsed. */
export function svelteTags(code: string, root: string): TemplateTag[] | null {
  const compiler = loaderFor(root)('svelte/compiler') as SvelteCompiler | null;
  if (!compiler) return null;
  let ast: SvelteNode;
  let modern = true;
  try {
    ast = compiler.parse(code, { modern: true });
    if (!ast.fragment) throw new Error('legacy');
  } catch {
    try {
      ast = compiler.parse(code); // Svelte 4
      modern = false;
    } catch {
      return null;
    }
  }

  const tags: TemplateTag[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { for (const v of value) visit(v); return; }
    if (!value || typeof value !== 'object') return;
    const node = value as SvelteNode;
    if (node.type === 'SvelteHead' || node.type === 'Head' || node.type === 'Style' || node.type === 'Script') return;
    const isElement = modern
      ? node.type === 'RegularElement'
      : node.type === 'Element' && typeof node.name === 'string' && /^[a-z]/.test(node.name) && !node.name.includes(':');
    if (isElement && typeof node.start === 'number' && node.name) {
      tags.push({
        start: node.start,
        insertAt: node.start + 1 + node.name.length,
        attributes: (node.attributes ?? []).filter((a) => a.type === 'Attribute').map((a) => a.name),
      });
    }
    for (const key of Object.keys(node)) {
      if (key === 'instance' || key === 'module' || key === 'css' || key === 'metadata' || key === 'parent') continue;
      visit(node[key]);
    }
  };
  visit(modern ? ast.fragment : ast.html);
  return tags;
}

/** 1-based line and column of each offset, computed in one pass. */
export function lineColumns(code: string, offsets: number[]): Map<number, { line: number; column: number }> {
  const sorted = [...new Set(offsets)].sort((a, b) => a - b);
  const out = new Map<number, { line: number; column: number }>();
  let line = 1;
  let lineStart = 0;
  let i = 0;
  for (const offset of sorted) {
    for (; i < offset; i++) {
      if (code.charCodeAt(i) === 10) { line++; lineStart = i + 1; }
    }
    out.set(offset, { line, column: offset - lineStart + 1 });
  }
  return out;
}

/** Writes `data-source` and `data-component` into each tag that doesn't have them. */
export function tagTemplate(
  code: string,
  tags: TemplateTag[],
  attrs: { path: string; component: string | undefined; sourceAttr: string; componentAttr: string | false },
): MagicString | null {
  if (tags.length === 0) return null;
  const positions = lineColumns(code, tags.map((t) => t.start));
  const s = new MagicString(code);
  let changed = false;
  for (const tag of tags) {
    const pos = positions.get(tag.start)!;
    let insert = '';
    if (!tag.attributes.includes(attrs.sourceAttr)) insert += ` ${attrs.sourceAttr}="${attrs.path}:${pos.line}:${pos.column}"`;
    if (attrs.componentAttr && attrs.component && !tag.attributes.includes(attrs.componentAttr)) insert += ` ${attrs.componentAttr}="${attrs.component}"`;
    if (insert) {
      s.appendLeft(tag.insertAt, insert);
      changed = true;
    }
  }
  return changed ? s : null;
}

/** `src/ui/Card.vue` → `Card`; `src/ui/Card/index.svelte` → `Card`. */
export function componentFromFile(file: string): string | undefined {
  const parts = file.replace(/\\/g, '/').split('/').filter(Boolean);
  let stem = parts.pop()?.replace(/\.[^.]+$/, '');
  if (stem === 'index') stem = parts.pop();
  return stem || undefined;
}
