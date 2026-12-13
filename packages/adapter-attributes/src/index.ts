import type { Adapter, AdapterResult, SourceLocation } from '@agentic-ui/core';

export interface AttributesAdapterOptions {
  /** Attribute naming the component an element belongs to. Default `data-component`. */
  componentAttribute?: string;
  /** Attribute holding `file:line` or `file:line:column`. Default `data-source`. */
  sourceAttribute?: string;
  /** Reported as `ComponentInfo.framework`. Default `'attributes'`. */
  framework?: string;
}

/** Parses `src/ui/Button.tsx:42` or `src/ui/Button.tsx:42:7`. A bare file name is allowed. */
export function parseSource(value: string): SourceLocation | undefined {
  const v = value.trim();
  if (!v) return undefined;
  const m = v.match(/^(.+?):(\d+)(?::(\d+))?$/);
  if (!m) return { file: v };
  const loc: SourceLocation = { file: m[1]!, line: Number(m[2]) };
  if (m[3]) loc.column = Number(m[3]);
  return loc;
}

/** The element and its ancestors, crossing out of open shadow roots. */
function* ancestry(el: Element): Generator<Element> {
  let node: Element | null = el;
  while (node) {
    yield node;
    if (node.parentElement) {
      node = node.parentElement;
    } else {
      const root = node.getRootNode();
      node = root instanceof ShadowRoot ? root.host : null;
    }
  }
}

/**
 * Reads component info from DOM attributes, so it works with any framework:
 * hand-written attributes, or the ones the Phase 3 build plugin adds.
 */
export function attributes(options: AttributesAdapterOptions = {}): Adapter {
  const componentAttr = options.componentAttribute ?? 'data-component';
  const sourceAttr = options.sourceAttribute ?? 'data-source';
  const framework = options.framework ?? 'attributes';

  return {
    name: 'attributes',

    detect: () =>
      typeof document !== 'undefined' && document.querySelector(`[${componentAttr}],[${sourceAttr}]`) !== null,

    resolve(el: Element): AdapterResult | null {
      const components: string[] = [];
      let source: SourceLocation | undefined;
      for (const node of ancestry(el)) {
        const name = node.getAttribute(componentAttr)?.trim();
        if (name && components[components.length - 1] !== name) components.push(name);
        if (!source) {
          const raw = node.getAttribute(sourceAttr);
          if (raw) source = parseSource(raw);
        }
      }
      if (components.length === 0 && !source) return null;

      const result: AdapterResult = { framework };
      if (components.length > 0) {
        result.name = components[0]!;
        result.hierarchy = components.reverse();
      }
      if (source) result.source = source;
      return result;
    },
  };
}
