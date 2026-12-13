import { stableClassNames, isHashedClass } from './classnames.js';

type QueryRoot = Document | ShadowRoot;

export function cssEscape(value: string): string {
  const native = (globalThis as { CSS?: { escape?: (v: string) => string } }).CSS?.escape;
  if (native) return native(value);
  return value
    .replace(/[^a-zA-Z0-9_\u00A0-\uFFFF-]/g, (ch) => `\\${ch}`)
    .replace(/^(\d)/, '\\3$1 ')
    .replace(/^-(\d)/, '-\\3$1 ');
}

export function attrValue(value: string): string {
  return `"${value.replace(/["\\]/g, '\\$&')}"`;
}

/** React useId output (":r1:", "«r1»") and hashed ids change between renders. */
function isStableId(id: string): boolean {
  if (/^:.*:$/.test(id) || /^«.*»$/.test(id)) return false;
  if (/^\d/.test(id)) return false;
  return !isHashedClass(id);
}

function queryRoot(el: Element): QueryRoot {
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root : el.ownerDocument;
}

function matchesOnly(selector: string, root: QueryRoot, el: Element): boolean {
  try {
    const found = root.querySelectorAll(selector);
    return found.length === 1 && found[0] === el;
  } catch {
    return false;
  }
}

/** A selector built from the element's own stable attributes, if one is unique. */
function ownSelector(el: Element, root: QueryRoot): string | undefined {
  const tag = el.tagName.toLowerCase();
  const candidates: string[] = [];
  const testId = el.getAttribute('data-testid');
  if (testId) candidates.push(`[data-testid=${attrValue(testId)}]`);
  if (el.id && isStableId(el.id)) candidates.push(`#${cssEscape(el.id)}`);
  const aria = el.getAttribute('aria-label');
  if (aria) candidates.push(`${tag}[aria-label=${attrValue(aria)}]`);
  const name = el.getAttribute('name');
  if (name) candidates.push(`${tag}[name=${attrValue(name)}]`);
  return candidates.find((c) => matchesOnly(c, root, el));
}

/** One step of a path: tag plus up to two stable classes, then :nth-of-type only if needed. */
function stepSelector(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const classes = stableClassNames(el).slice(0, 2).map((c) => `.${cssEscape(c)}`).join('');
  const base = tag + classes;
  const parent = el.parentElement;
  if (!parent) return base;
  const same = Array.from(parent.children).filter((c) => c.matches(base));
  if (same.length <= 1) return base;
  const sameTag = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
  return `${base}:nth-of-type(${sameTag.indexOf(el) + 1})`;
}

/**
 * Builds the shortest stable selector for `el` within its document or shadow root.
 * Prefers data-testid, id and aria-label; falls back to a path anchored at the
 * nearest ancestor that has a unique stable attribute.
 */
export function buildSelector(el: Element): string {
  const root = queryRoot(el);
  const own = ownSelector(el, root);
  if (own) return own;

  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur) {
    if (cur !== el) {
      const anchor = ownSelector(cur, root);
      if (anchor) {
        parts.unshift(anchor);
        break;
      }
    }
    parts.unshift(stepSelector(cur));
    const candidate = parts.join(' > ');
    // A positional path is only trusted once it hangs off a stable anchor;
    // "span:nth-of-type(2)" alone breaks as soon as the page changes.
    if (!candidate.includes(':nth-of-type(') && matchesOnly(candidate, root, el)) return candidate;
    cur = cur.parentElement;
  }
  return parts.join(' > ');
}
