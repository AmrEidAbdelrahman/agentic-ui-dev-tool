// Annotations are written to disk and pasted into agents, so capture keeps only
// what is needed to find code. See "Privacy" in the spec.

export const DEFAULT_IGNORE_ATTRIBUTE = 'data-agentic-ui-ignore';
export const TEXT_MAX_LENGTH = 120;

const ATTRIBUTE_ALLOWLIST = ['name', 'placeholder', 'type', 'href', 'alt', 'title'] as const;

/** Keeps origin and path; drops query and hash, which often carry tokens. */
export function sanitizeUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return '';
  }
}

/** Keeps the path of http(s) links only. mailto:, tel: and javascript: are dropped. */
export function sanitizeHref(href: string, base: string): string | undefined {
  try {
    const u = new URL(href, base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return u.pathname;
  } catch {
    return undefined;
  }
}

export function isIgnored(el: Element, ignoreAttribute = DEFAULT_IGNORE_ATTRIBUTE): boolean {
  return el.closest(`[${ignoreAttribute}]`) !== null;
}

function isPasswordInput(el: Element): boolean {
  return el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'password';
}

/** True for a password field, anything inside one's label, or a label for one. */
export function isPasswordRelated(el: Element): boolean {
  if (isPasswordInput(el)) return true;
  const label = el.closest('label');
  if (!label) return false;
  const forId = label.getAttribute('for');
  if (forId) {
    const target = label.ownerDocument.getElementById(forId);
    if (target && isPasswordInput(target)) return true;
  }
  return label.querySelector('input[type="password"]') !== null;
}

export function allowedAttributes(el: Element, base: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const name of ATTRIBUTE_ALLOWLIST) {
    const raw = el.getAttribute(name);
    if (raw === null || raw === '') continue;
    if (name === 'href') {
      const path = sanitizeHref(raw, base);
      if (path) out.href = path;
    } else {
      out[name] = raw;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
