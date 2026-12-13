import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Annotation, ElementInfo, SourceLocation } from '@agentic-ui/core';

/** Absolute paths (or file:// URLs) inside the project become project-relative. Others are left alone. */
export function toRelative(file: string, root: string): string {
  let p = file;
  if (p.startsWith('file://')) {
    try { p = fileURLToPath(p); } catch { return file; }
  }
  if (!path.isAbsolute(p)) return file;
  const rel = path.relative(root, p);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return file;
  return rel.split(path.sep).join('/');
}

function fixLocation(loc: SourceLocation | undefined, root: string): SourceLocation | undefined {
  return loc ? { ...loc, file: toRelative(loc.file, root) } : undefined;
}

function fixElement(el: ElementInfo, root: string): ElementInfo {
  const c = el.component;
  if (!c) return el;
  const component = { ...c };
  const source = fixLocation(c.source, root);
  const callSite = fixLocation(c.callSite, root);
  if (source) component.source = source;
  if (callSite) component.callSite = callSite;
  return { ...el, component };
}

/** Only the bridge knows the project root, so it makes adapter paths relative to it. */
export function relativizeAnnotation(a: Annotation, root: string): Annotation {
  const t = a.target;
  const target =
    t.kind === 'text' ? { ...t, element: fixElement(t.element, root) } : { ...t, elements: t.elements.map((e) => fixElement(e, root)) };
  return { ...a, target } as Annotation;
}
