// Just enough of React's internal fiber shape to read component info in
// development builds. These fields are not public API; the e2e tests pin the
// React versions this works with.

export interface DebugSource { fileName: string; lineNumber: number; columnNumber?: number }

export interface Fiber {
  tag: number;
  type: unknown;
  elementType: unknown;
  return: Fiber | null;
  _debugSource?: DebugSource | null;   // React 18, with the JSX source transform
  _debugStack?: { stack?: string } | null; // React 19: Error captured at element creation
  _debugInfo?: unknown[] | null;        // React 19: Server Components that rendered this fiber
}

export interface ServerComponentInfo { name: string; env: string; stack?: string }

// FunctionComponent, ClassComponent, IndeterminateComponent (React 18), ForwardRef, Memo, SimpleMemo
export const COMPONENT_TAGS = new Set([0, 1, 2, 11, 14, 15]);

const FIBER_KEY = /^__react(Fiber|InternalInstance)\$/;
const CONTAINER_KEY = /^__reactContainer\$/;

function fiberKey(node: object): string | undefined {
  return Object.keys(node).find((k) => FIBER_KEY.test(k));
}

/** The fiber for an element, or for its nearest ancestor that has one. */
export function fiberFor(el: Element): Fiber | null {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const key = fiberKey(node);
    if (key) return (node as unknown as Record<string, Fiber>)[key] ?? null;
  }
  return null;
}

export function hasReact(doc: Document): boolean {
  const hook = (globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: { renderers?: Map<unknown, unknown> } })
    .__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (hook?.renderers && hook.renderers.size > 0) return true;
  const els = doc.body ? doc.body.querySelectorAll('*') : [];
  for (let i = 0; i < Math.min(els.length, 200); i++) {
    const keys = Object.keys(els[i]!);
    if (keys.some((k) => FIBER_KEY.test(k) || CONTAINER_KEY.test(k))) return true;
  }
  return false;
}

export function componentName(type: unknown): string | null {
  if (!type) return null;
  if (typeof type === 'function') {
    const t = type as { displayName?: string; name?: string };
    return t.displayName || t.name || null;
  }
  if (typeof type === 'object') {
    const t = type as { displayName?: string; render?: unknown; type?: unknown };
    return t.displayName || componentName(t.render) || componentName(t.type); // forwardRef, memo
  }
  return null;
}

export function stackOf(value: unknown): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  const s = (value as { stack?: unknown }).stack;
  return typeof s === 'string' ? s : undefined;
}

/** Server Components listed on a fiber, outermost first. */
export function serverComponents(f: Fiber): ServerComponentInfo[] {
  if (!Array.isArray(f._debugInfo)) return [];
  const out: ServerComponentInfo[] = [];
  for (const entry of f._debugInfo) {
    const e = entry as { name?: unknown; env?: unknown; debugStack?: unknown };
    if (typeof e?.name !== 'string' || typeof e.env !== 'string') continue;
    const info: ServerComponentInfo = { name: e.name, env: e.env };
    const stack = stackOf(e.debugStack);
    if (stack) info.stack = stack;
    out.push(info);
  }
  return out;
}
