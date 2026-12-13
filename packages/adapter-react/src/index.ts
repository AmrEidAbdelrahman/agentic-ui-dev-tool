import type { Adapter, AdapterResult, SourceLocation } from '@agentic-ui/core';
import { COMPONENT_TAGS, componentName, fiberFor, hasReact, serverComponents, stackOf, type Fiber } from './fiber.js';
import { toProjectPath, isLibraryPath } from './paths.js';
import { ScriptMaps, StackResolver, type FrameResult, type ServerFrameResolver } from './resolver.js';

export type { ServerFrameResolver, Location } from './resolver.js';
export type { StackFrame } from './stack.js';
export { isServerFrame, serverFrameFile, parseStack } from './stack.js';
export { toProjectPath, isLibraryPath } from './paths.js';

export interface ReactAdapterOptions {
  /** Absolute project root, so absolute source paths become relative. The bridge supplies it. */
  projectRoot?: string;
  /** Maps Server Component frames. The bridge supplies it; without it, Server Components have names only. */
  resolveServerFrames?: ServerFrameResolver;
  /**
   * How long to wait for source maps before returning names without locations.
   * Kept under core's 500 ms adapter timeout so a slow map never loses the hierarchy.
   */
  sourceTimeoutMs?: number;
  /** Keep at most this many hierarchy entries, innermost first. */
  maxHierarchy?: number;
}

interface Entry { name: string; server: boolean; site: Promise<FrameResult> }

function toLocation(r: FrameResult | undefined): SourceLocation | undefined {
  if (!r || r === 'library') return undefined;
  const loc: SourceLocation = { file: r.file, line: r.line };
  if (r.column !== undefined) loc.column = r.column;
  return loc;
}

export function react(options: ReactAdapterOptions = {}): Adapter {
  const origin = typeof location !== 'undefined' ? location.origin : undefined;
  const paths = { ...(options.projectRoot ? { projectRoot: options.projectRoot } : {}), ...(origin ? { origin } : {}) };
  const maps = new ScriptMaps((url) => fetch(url));
  const resolver = new StackResolver(maps, paths, options.resolveServerFrames);
  const timeoutMs = options.sourceTimeoutMs ?? 400;
  const maxHierarchy = options.maxHierarchy ?? 25;

  return {
    name: 'react',

    detect: () => typeof document !== 'undefined' && hasReact(document),

    async resolve(el: Element): Promise<AdapterResult | null> {
      const host = fiberFor(el);
      if (!host) return null;

      const deadline = new Promise<null>((r) => setTimeout(() => r(null), timeoutMs));
      const withDeadline = (p: Promise<FrameResult>) => Promise.race([p, deadline]);

      // React 18 dev builds put _debugSource on every fiber created from app JSX.
      // Fibers without it were created inside compiled dependencies.
      const legacy = host._debugSource != null;
      const locate = (stack: string | undefined, debugSource?: Fiber['_debugSource']): Promise<FrameResult> => {
        if (debugSource) {
          const file = toProjectPath(debugSource.fileName, paths);
          return Promise.resolve(isLibraryPath(file) ? 'library' : { file, line: debugSource.lineNumber, ...(debugSource.columnNumber ? { column: debugSource.columnNumber } : {}) });
        }
        if (legacy) return Promise.resolve('library');
        return stack ? withDeadline(resolver.firstAppFrame(stack)) : Promise.resolve(null);
      };

      // Walk up from the clicked node. Client components come from fibers; Server
      // Components have no fiber and are listed in _debugInfo on the fibers they rendered.
      const entries: Entry[] = [];
      for (let f: Fiber | null = host; f; f = f.return) {
        if (COMPONENT_TAGS.has(f.tag)) {
          const name = componentName(f.type) ?? componentName(f.elementType);
          if (name) entries.push({ name, server: false, site: locate(stackOf(f._debugStack), f._debugSource) });
        }
        for (const s of serverComponents(f).reverse()) {
          entries.push({ name: s.name, server: true, site: s.stack ? withDeadline(resolver.firstAppFrame(s.stack)) : Promise.resolve(null) });
        }
      }
      const [sourceResult, ...sites] = await Promise.all([
        locate(stackOf(host._debugStack), host._debugSource),
        ...entries.map((e) => e.site),
      ]);

      // Keep client components rendered from app code (drops framework internals).
      // Keep every Server Component: routes and layouts are rendered by the framework.
      const kept: Array<{ name: string; server: boolean; site: FrameResult }> = [];
      entries.forEach((e, i) => {
        const site = sites[i] ?? null;
        if (!e.server && site === 'library') return;
        const prev = kept[kept.length - 1];
        if (prev && prev.name === e.name && prev.server === e.server) return; // memo + inner function
        kept.push({ name: e.name, server: e.server, site });
      });

      const nearest = kept[0];
      if (!nearest) return null;
      const result: AdapterResult = {
        framework: 'react',
        name: nearest.name,
        hierarchy: kept.slice(0, maxHierarchy).map((e) => e.name).reverse(),
        environment: nearest.server ? 'server' : 'client',
      };
      const source = toLocation(sourceResult);
      const callSite = toLocation(nearest.site);
      if (source) result.source = source;
      if (callSite) result.callSite = callSite;
      return result;
    },

    /** Loads source maps for the page's scripts ahead of the first capture. */
    async prepare(): Promise<void> {
      if (typeof performance === 'undefined' || !origin) return;
      const urls = performance
        .getEntriesByType('resource')
        .map((e) => e.name)
        .filter((u) => u.startsWith(origin) && /\.(m?js|jsx|tsx?)(\?|$)/.test(u) && !u.includes('/.vite/deps/'))
        .slice(0, 40);
      for (const u of urls) if (!maps.has(u)) await maps.get(u);
    },
  };
}
