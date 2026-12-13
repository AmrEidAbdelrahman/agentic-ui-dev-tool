import type { Adapter, AdapterResult, ComponentInfo } from './types.js';

export const DEFAULT_ADAPTER_TIMEOUT_MS = 500;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      () => { clearTimeout(timer); resolve(null); },
    );
  });
}

/**
 * Merges adapter results field by field. Each field comes from the first
 * result (in registration order) that has it. `framework` and `environment`
 * follow the adapter that supplied `hierarchy`.
 */
export function mergeComponentInfo(results: Array<AdapterResult | null | undefined>): ComponentInfo | undefined {
  const present = results.filter((r): r is AdapterResult => r != null);
  const withHierarchy = present.find((r) => r.hierarchy && r.hierarchy.length > 0);
  const withName = present.find((r) => r.name);
  const source = present.find((r) => r.source)?.source;
  const callSite = present.find((r) => r.callSite)?.callSite;

  const hierarchy = withHierarchy?.hierarchy ?? [];
  const name = withName?.name ?? hierarchy[hierarchy.length - 1];
  if (!name && !source && !callSite) return undefined;

  const framework =
    withHierarchy?.framework ?? withName?.framework ?? present.find((r) => r.framework)?.framework ?? 'unknown';

  const info: ComponentInfo = { framework, name: name ?? 'Unknown', hierarchy };
  if (source) info.source = source;
  if (callSite) info.callSite = callSite;
  const environment = withHierarchy?.environment ?? withName?.environment;
  if (environment) info.environment = environment;
  return info;
}

/** Holds the registered adapters and remembers which ones detected their framework. */
export class AdapterRegistry {
  private readonly detected = new Set<Adapter>();

  constructor(
    private readonly adapters: Adapter[],
    private readonly timeoutMs = DEFAULT_ADAPTER_TIMEOUT_MS,
  ) {}

  /** detect() is re-checked at capture time until it returns true, so late-loading frameworks are picked up. */
  active(): Adapter[] {
    return this.adapters.filter((a) => {
      if (this.detected.has(a)) return true;
      let ok = false;
      try { ok = a.detect(); } catch { ok = false; }
      if (ok) this.detected.add(a);
      return ok;
    });
  }

  async resolve(el: Element): Promise<ComponentInfo | undefined> {
    const results = await Promise.all(
      this.active().map((a) =>
        withTimeout(Promise.resolve().then(() => a.resolve(el)), this.timeoutMs),
      ),
    );
    return mergeComponentInfo(results);
  }

  /** Lets active adapters warm their caches. Never throws. */
  async prepare(): Promise<void> {
    await Promise.all(this.active().map((a) => Promise.resolve().then(() => a.prepare?.()).catch(() => {})));
  }

  route(): string | undefined {
    for (const a of this.active()) {
      try {
        const r = a.route?.();
        if (r) return r;
      } catch {
        // an adapter's route() failing must not break capture
      }
    }
    return undefined;
  }
}
