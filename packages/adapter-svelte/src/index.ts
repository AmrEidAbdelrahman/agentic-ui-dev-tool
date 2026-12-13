import { isLibraryPath, toProjectPath, type Adapter, type AdapterResult, type PathOptions, type SourceLocation } from '@agentic-ui/core';

// Svelte's development builds put `__svelte_meta` on every element:
//   Svelte 5: { loc: { file, line, column }, parent: { type, file, line, column, componentTag?, parent } | null }
//   Svelte 4: { loc: { file, line, column, char } }
// `loc` is where the element is written. The `parent` chain lists the blocks and
// components it renders inside; a `component` entry's file:line is where that
// component's tag is written. Not public API; the e2e tests pin the versions.

interface Loc { file: string; line: number; column: number }
interface ParentMeta { type: string; file: string; line: number; column: number; componentTag?: string; parent: ParentMeta | null }
interface SvelteMeta { loc?: Loc; parent?: ParentMeta | null }

export interface SvelteAdapterOptions {
  /** Absolute project root, so absolute paths become relative. */
  projectRoot?: string;
  /** Keep at most this many hierarchy entries, innermost first. */
  maxHierarchy?: number;
}

/** `src/ui/Card.svelte` → `Card`; `src/routes/+page.svelte` → `+page`; `src/ui/Card/index.svelte` → `Card`. */
export function nameFromFile(file: string): string | undefined {
  const parts = file.replace(/\\/g, '/').split('/').filter(Boolean);
  let stem = parts.pop()?.replace(/\.[^.]+$/, '');
  if (stem === 'index') stem = parts.pop();
  return stem || undefined;
}

/** The element and its ancestors, crossing out of open shadow roots. */
function* ancestry(el: Element): Generator<Element> {
  let node: Element | null = el;
  while (node) {
    yield node;
    if (node.parentElement) node = node.parentElement;
    else {
      const root = node.getRootNode();
      node = root instanceof ShadowRoot ? root.host : null;
    }
  }
}

const metaOf = (node: Element): SvelteMeta | undefined => (node as { __svelte_meta?: SvelteMeta }).__svelte_meta;

export function hasSvelte(doc: Document): boolean {
  if ((globalThis as { __svelte?: unknown }).__svelte) return true;
  const els = doc.body ? doc.body.querySelectorAll('*') : [];
  for (let i = 0; i < Math.min(els.length, 200); i++) if (metaOf(els[i]!)) return true;
  return false;
}

/**
 * Reads component names and source locations from Svelte 5 (and Svelte 4) development builds.
 * `source` is where the element is written; `callSite` is where its component's tag is written.
 */
export function svelte(options: SvelteAdapterOptions = {}): Adapter {
  const origin = typeof location !== 'undefined' ? location.origin : undefined;
  const paths: PathOptions = { ...(options.projectRoot ? { projectRoot: options.projectRoot } : {}), ...(origin ? { origin } : {}) };
  const maxHierarchy = options.maxHierarchy ?? 25;
  const toLoc = (l: { file: string; line: number; column: number }): SourceLocation => ({
    file: toProjectPath(l.file, paths),
    line: l.line,
    column: l.column + 1, // Svelte's columns are 0-based
  });

  return {
    name: 'svelte',

    detect: () => typeof document !== 'undefined' && hasSvelte(document),

    resolve(el: Element): AdapterResult | null {
      // The nearest element written in app code: elements a library component
      // renders point into node_modules.
      let meta: SvelteMeta | undefined;
      let fallback: SvelteMeta | undefined;
      for (const node of ancestry(el)) {
        const m = metaOf(node);
        if (!m?.loc) continue;
        fallback ??= m;
        if (!isLibraryPath(toProjectPath(m.loc.file, paths))) { meta = m; break; }
      }
      meta ??= fallback;
      if (!meta?.loc) return null;

      // Components the element renders inside, innermost first. Tags written in
      // library files are that library's internals.
      const components: Array<{ name: string; site: SourceLocation }> = [];
      let outermostFile: string | undefined;
      for (let p = meta.parent ?? null; p; p = p.parent) {
        if (p.type !== 'component') continue;
        outermostFile = p.file;
        const site = toLoc(p);
        if (isLibraryPath(site.file ?? '')) continue;
        components.push({ name: p.componentTag || nameFromFile(p.file) || 'Anonymous', site });
      }

      // The root component has no entry: name it after the file its outermost tag sits in
      // (or, with no components at all, after the element's own file).
      const rootFile = outermostFile ?? meta.loc.file;
      const rootName = nameFromFile(toProjectPath(rootFile, paths));
      const names = components.map((c) => c.name);
      if (rootName && !isLibraryPath(toProjectPath(rootFile, paths))) names.push(rootName);
      if (names.length === 0) return null;

      const result: AdapterResult = {
        framework: 'svelte',
        name: names[0]!,
        hierarchy: names.slice(0, maxHierarchy).reverse(),
        environment: 'client',
        source: toLoc(meta.loc),
      };
      const callSite = components[0]?.site;
      if (callSite) result.callSite = callSite;
      return result;
    },
  };
}
