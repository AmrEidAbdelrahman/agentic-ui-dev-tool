import type { GrepAnchors } from './types.js';
import { stableClassNames } from './classnames.js';
import { allowedAttributes, DEFAULT_IGNORE_ATTRIBUTE, isPasswordRelated, TEXT_MAX_LENGTH } from './privacy.js';

const SKIP_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'INPUT', 'TEXTAREA', 'SELECT']);

/** Visible text, whitespace collapsed, skipping ignored and sensitive subtrees. Max 120 chars. */
export function visibleText(el: Element, ignoreAttribute = DEFAULT_IGNORE_ATTRIBUTE): string {
  const parts: string[] = [];
  let length = 0;
  const walk = (node: Node): void => {
    if (length > TEXT_MAX_LENGTH) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.textContent ?? '';
      parts.push(t);
      length += t.length;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const child = node as Element;
    if (SKIP_TEXT_TAGS.has(child.tagName)) return;
    if (child.hasAttribute(ignoreAttribute)) return;
    if (child.getAttribute('aria-hidden') === 'true') return;
    for (const c of Array.from(child.childNodes)) walk(c);
  };
  walk(el);
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX_LENGTH);
}

export function buildAnchors(el: Element, ignoreAttribute = DEFAULT_IGNORE_ATTRIBUTE): GrepAnchors {
  const anchors: GrepAnchors = {};
  if (!isPasswordRelated(el)) {
    const text = visibleText(el, ignoreAttribute);
    if (text) anchors.text = text;
  }
  const testId = el.getAttribute('data-testid');
  if (testId) anchors.testId = testId;
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) anchors.ariaLabel = ariaLabel;
  const role = el.getAttribute('role');
  if (role) anchors.role = role;
  const classNames = stableClassNames(el);
  if (classNames.length > 0) anchors.classNames = classNames;
  const attributes = allowedAttributes(el, el.ownerDocument.baseURI);
  if (attributes) anchors.attributes = attributes;
  return anchors;
}
