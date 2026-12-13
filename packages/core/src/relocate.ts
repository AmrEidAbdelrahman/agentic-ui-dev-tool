import type { ElementInfo } from './types.js';
import { visibleText } from './anchors.js';
import { attrValue } from './selector.js';

function all(root: ParentNode, selector: string): Element[] {
  try {
    return Array.from(root.querySelectorAll(selector));
  } catch {
    return [];
  }
}

/** Text with numbers and spacing evened out, so "3 active" still matches "4 active". */
const loose = (t: string) => t.replace(/\d+([.,]\d+)*/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Whether an element can be the one captured: nothing about it contradicts the anchors.
 * `exact` also wants the same text; otherwise only numbers in it may differ.
 */
function agrees(e: Element, info: ElementInfo, exact: boolean): boolean {
  const a = info.anchors;
  // A matching test id is enough to allow another tag (a div that became a section).
  if (a.testId) { if (e.getAttribute('data-testid') !== a.testId) return false; }
  else if (e.tagName.toLowerCase() !== info.tag.toLowerCase()) return false;
  if (a.ariaLabel && e.getAttribute('aria-label') !== a.ariaLabel) return false;
  if (a.text) {
    const text = visibleText(e);
    if (exact ? text !== a.text : loose(text) !== loose(a.text)) return false;
  }
  return true;
}

/**
 * Finds the element an annotation points at after a reload or hot reload. A unique test id
 * is trusted first. The selector's element counts only when it agrees with the anchors: a
 * positional selector can match a different element once the page changes (a list
 * reordered, an item added), and a wrong pin is worse than a detached one. Then the
 * anchors alone (aria-label + role, text + tag), then the selector's element again when
 * only numbers in its text changed. Returns null when nothing fits: the pin is detached.
 */
export function relocate(info: ElementInfo, doc: Document = document): Element | null {
  let root: ParentNode = doc;
  if (info.shadowHost) {
    const host = all(doc, info.shadowHost);
    const shadow = host.length === 1 ? host[0]?.shadowRoot : null;
    if (!shadow) return null;
    root = shadow;
  }

  const a = info.anchors;
  const one = (found: Element[]) => (found.length === 1 ? found[0]! : null);
  const byTestId = a.testId ? one(all(root, `[data-testid=${attrValue(a.testId)}]`)) : null;
  if (byTestId) return byTestId;

  const bySelector = one(all(root, info.selector));
  if (bySelector && agrees(bySelector, info, true)) return bySelector;

  const strategies: Array<() => Element[]> = [
    () =>
      a.ariaLabel
        ? all(root, `[aria-label=${attrValue(a.ariaLabel)}]`).filter(
            (e) => (!a.role || e.getAttribute('role') === a.role) && agrees(e, info, false),
          )
        : [],
    () => (a.text ? all(root, info.tag).filter((e) => visibleText(e) === a.text && agrees(e, info, true)) : []),
  ];
  for (const strategy of strategies) {
    const found = one(strategy());
    if (found) return found;
  }
  return bySelector && agrees(bySelector, info, false) ? bySelector : null;
}
