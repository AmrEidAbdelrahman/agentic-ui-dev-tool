import { isLibraryPath, toProjectPath, type Adapter, type AdapterResult, type PathOptions, type SourceLocation } from '@agentic-ui/core';

// Angular's development mode publishes a debug API on `window.ng`. `getComponent(el)`
// returns the component whose host element is `el`. The Angular CLI's dev builds
// (AOT) also call ɵsetClassDebugInfo, which puts { className, filePath, lineNumber }
// on each component definition. Production builds have neither.

interface DebugInfo { className?: string; filePath?: string; lineNumber?: number }
interface ComponentType { name?: string; ɵcmp?: { debugInfo?: DebugInfo | null } }
interface NgGlobal { getComponent?: (el: Element) => { constructor: ComponentType } | null }

export interface AngularAdapterOptions {
  /** Absolute project root, so absolute paths become relative. */
  projectRoot?: string;
  /** Keep at most this many hierarchy entries, innermost first. */
  maxHierarchy?: number;
}

const ngGlobal = (): NgGlobal | undefined => (globalThis as { ng?: NgGlobal }).ng;

/** The element and its ancestors, crossing out of open shadow roots (ShadowDom encapsulation). */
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

/** esbuild renames decorated classes to `_Foo` to hoist them; the name in the source is `Foo`. */
export function className(type: ComponentType): string | undefined {
  const name = type.ɵcmp?.debugInfo?.className || type.name;
  return name ? name.replace(/^_+(?=[A-Z])/, '') : undefined;
}

export function hasAngular(doc: Document): boolean {
  return typeof ngGlobal()?.getComponent === 'function' && doc.querySelector('[ng-version]') !== null;
}

/**
 * Reads component names, and with the Angular CLI's dev builds their files and lines,
 * from Angular's development-mode debug API. The hierarchy follows the DOM, so content
 * projected into a component lists that component.
 */
export function angular(options: AngularAdapterOptions = {}): Adapter {
  const origin = typeof location !== 'undefined' ? location.origin : undefined;
  const paths: PathOptions = { ...(options.projectRoot ? { projectRoot: options.projectRoot } : {}), ...(origin ? { origin } : {}) };
  const maxHierarchy = options.maxHierarchy ?? 25;

  return {
    name: 'angular',

    detect: () => typeof document !== 'undefined' && hasAngular(document),

    resolve(el: Element): AdapterResult | null {
      const getComponent = ngGlobal()?.getComponent;
      if (typeof getComponent !== 'function') return null;

      const found: Array<{ name: string; source?: SourceLocation }> = [];
      for (const node of ancestry(el)) {
        let instance: { constructor: ComponentType } | null = null;
        try { instance = getComponent(node); } catch { instance = null; } // throws on non-Angular nodes in some versions
        if (!instance) continue;
        const type = instance.constructor;
        const name = className(type);
        if (!name) continue;
        const info = type.ɵcmp?.debugInfo;
        let source: SourceLocation | undefined;
        if (info?.filePath) {
          const file = toProjectPath(info.filePath, paths);
          if (isLibraryPath(file)) continue; // a library's own component
          source = info.lineNumber ? { file, line: info.lineNumber } : { file };
        }
        found.push(source ? { name, source } : { name });
      }

      const nearest = found[0];
      if (!nearest) return null;
      const result: AdapterResult = {
        framework: 'angular',
        name: nearest.name,
        hierarchy: found.slice(0, maxHierarchy).map((c) => c.name).reverse(),
        environment: 'client',
      };
      if (nearest.source) result.source = nearest.source;
      return result;
    },
  };
}
