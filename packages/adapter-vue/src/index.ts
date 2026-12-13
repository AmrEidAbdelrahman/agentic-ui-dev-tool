import { isLibraryPath, toProjectPath, type Adapter, type AdapterResult, type PathOptions, type SourceLocation } from '@agentic-ui/core';

// Just enough of Vue's internals to read component info in development builds.
// Vue 3 puts `__vueParentComponent` on elements when __DEV__ or devtools are on;
// Vue 2 puts `__vue__` on each component's root element. Neither is public API;
// the e2e tests pin the versions this works with.

interface Vue3Type { name?: string; __name?: string; __file?: string; displayName?: string }
interface Vue3Instance { type: Vue3Type; parent: Vue3Instance | null }
interface Vue2Instance {
  $options: { name?: string; _componentTag?: string; __file?: string; _base?: unknown };
  $parent?: Vue2Instance | null;
  $root?: Vue2Instance;
}

interface Component { name: string; file?: string }

export interface VueAdapterOptions {
  /** Absolute project root, so absolute `__file` paths become relative. */
  projectRoot?: string;
  /** Keep at most this many hierarchy entries, innermost first. */
  maxHierarchy?: number;
}

/** Built-in components that are framework plumbing, not app structure. */
const INTERNAL = new Set([
  'BaseTransition', 'Transition', 'TransitionGroup', 'KeepAlive', 'Suspense', 'Teleport',
  'RouterView', 'RouterLink', 'transition', 'transition-group', 'keep-alive', 'router-view', 'router-link',
]);

/** `src/ui/Card.vue` → `Card`; `src/ui/Card/index.vue` → `Card`. */
export function nameFromFile(file: string): string | undefined {
  const parts = file.replace(/\\/g, '/').split('/').filter(Boolean);
  let stem = parts.pop()?.replace(/\.[^.]+$/, '');
  if (stem === 'index') stem = parts.pop();
  return stem || undefined;
}

/** PascalCases a kebab-case registration name, the way Vue devtools shows it. */
function pascal(name: string): string {
  return name.replace(/(?:^|[-_])(\w)/g, (_, c: string) => c.toUpperCase());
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

function vue3Chain(el: Element): Component[] | null {
  for (const node of ancestry(el)) {
    let inst: Vue3Instance | null | undefined = (node as { __vueParentComponent?: Vue3Instance }).__vueParentComponent;
    if (!inst) continue;
    const out: Component[] = [];
    for (; inst; inst = inst.parent) {
      const t = inst.type ?? {};
      const raw = t.name || t.__name || t.displayName || (t.__file ? nameFromFile(t.__file) : undefined);
      const c: Component = { name: raw ? pascal(raw) : 'Anonymous' };
      if (t.__file) c.file = t.__file;
      out.push(c);
    }
    return out;
  }
  return null;
}

function vue2Chain(el: Element): Component[] | null {
  for (const node of ancestry(el)) {
    let vm: Vue2Instance | null | undefined = (node as { __vue__?: Vue2Instance }).__vue__;
    if (!vm) continue;
    const out: Component[] = [];
    for (; vm; vm = vm.$parent ?? null) {
      const o = vm.$options ?? {};
      const isRoot = vm.$root === vm;
      const raw = o.name || o._componentTag || (o.__file ? nameFromFile(o.__file) : undefined) || (isRoot ? 'Root' : undefined);
      const c: Component = { name: raw ? pascal(raw) : 'Anonymous' };
      if (o.__file) c.file = o.__file;
      out.push(c);
    }
    return out;
  }
  return null;
}

export function hasVue(doc: Document): boolean {
  if ((globalThis as { __VUE__?: unknown }).__VUE__) return true;
  const els = doc.body ? doc.body.querySelectorAll('*') : [];
  for (let i = 0; i < Math.min(els.length, 200); i++) {
    const e = els[i] as unknown as Record<string, unknown>;
    if (e.__vue_app__ || e.__vueParentComponent || e.__vue__) return true;
  }
  return false;
}

/**
 * Reads component names and files from Vue 3 (and Vue 2) development builds.
 * `source` is the file of the component the element sits in; `callSite` is the
 * file of the component that rendered it. Vue keeps no line numbers at runtime.
 */
export function vue(options: VueAdapterOptions = {}): Adapter {
  const origin = typeof location !== 'undefined' ? location.origin : undefined;
  const paths: PathOptions = { ...(options.projectRoot ? { projectRoot: options.projectRoot } : {}), ...(origin ? { origin } : {}) };
  const maxHierarchy = options.maxHierarchy ?? 25;

  return {
    name: 'vue',

    detect: () => typeof document !== 'undefined' && hasVue(document),

    resolve(el: Element): AdapterResult | null {
      const chain = vue3Chain(el) ?? vue2Chain(el);
      if (!chain) return null;

      // Drop components from dependencies and Vue's own plumbing, then repeats
      // (a wrapper whose only child is itself, as some HOCs do).
      const kept: Component[] = [];
      for (const c of chain) {
        const file = c.file ? toProjectPath(c.file, paths) : undefined;
        if (file && isLibraryPath(file)) continue;
        if (!file && INTERNAL.has(c.name)) continue;
        if (c.name === 'Anonymous' && !file) continue;
        const prev = kept[kept.length - 1];
        if (prev && prev.name === c.name && prev.file === file) continue;
        kept.push(file ? { name: c.name, file } : { name: c.name });
      }

      const nearest = kept[0];
      if (!nearest) return null;
      const result: AdapterResult = {
        framework: 'vue',
        name: nearest.name,
        hierarchy: kept.slice(0, maxHierarchy).map((c) => c.name).reverse(),
        environment: 'client',
      };
      if (nearest.file) result.source = { file: nearest.file } satisfies SourceLocation;
      const parentFile = kept[1]?.file;
      if (parentFile) result.callSite = { file: parentFile };
      return result;
    },
  };
}
