import type { Annotation, AnnotationResult, ConfigSchema, Handler } from './types.js';

export type ConfigValidation =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; errors: Record<string, string> };

function empty(v: unknown): boolean {
  return v === undefined || v === null || v === '';
}

/**
 * Checks settings against a handler's schema and fills defaults. The npm package
 * runs it on `init()` options; the extension runs it on the settings form.
 */
export function validateConfig(schema: ConfigSchema, input: Record<string, unknown>): ConfigValidation {
  const value: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  const required = new Set(schema.required ?? []);
  // A field shown only for some settings (`x-show-if`) is required only while it's shown.
  const shown = (key: string): boolean => {
    const cond = schema.properties[key]?.['x-show-if'];
    if (!cond) return true;
    const other = schema.properties[cond.field];
    let v = input[cond.field];
    if (empty(v) && other?.default !== undefined) v = other.default;
    if (other?.type === 'boolean' && (v === 'true' || v === 'false')) v = v === 'true';
    return v === cond.equals;
  };
  for (const [key, field] of Object.entries(schema.properties)) {
    let v = input[key];
    if (empty(v) && field.default !== undefined) v = field.default;
    if (empty(v)) {
      if (required.has(key) && shown(key)) errors[key] = `${field.title} is required.`;
      continue;
    }
    if (field.type === 'number' && typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) v = Number(v);
    if (field.type === 'boolean' && (v === 'true' || v === 'false')) v = v === 'true';
    if (typeof v !== field.type) { errors[key] = `${field.title} must be a ${field.type}.`; continue; }
    if (field.enum && !field.enum.includes(v as string | number)) { errors[key] = `${field.title} must be one of ${field.enum.join(', ')}.`; continue; }
    if (typeof v === 'string') {
      v = v.trim();
      if (field.format === 'uri' && !/^https?:\/\/[^\s/]+/.test(v as string)) { errors[key] = `${field.title} must be a URL starting with https://.`; continue; }
      if (field.format === 'email' && !/^[^\s@]+@[^\s@]+$/.test(v as string)) { errors[key] = `${field.title} must be an email address.`; continue; }
    }
    value[key] = v;
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}

/** Splits settings into what may be synced or exported, and secrets (fields marked `writeOnly`). */
export function splitSecrets(schema: ConfigSchema, config: Record<string, unknown>): { plain: Record<string, unknown>; secrets: Record<string, unknown> } {
  const plain: Record<string, unknown> = {};
  const secrets: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config)) (schema.properties[k]?.writeOnly ? secrets : plain)[k] = v;
  return { plain, secrets };
}

/** Links an annotation was filed under, by handler name. */
export function filedLinks(a: Annotation): Record<string, string> {
  const links = a.extensions?.links;
  return links && typeof links === 'object' ? (links as Record<string, string>) : {};
}

/** Handlers that filed the annotation without a link (`AnnotationResult.filed`), e.g. a Slack webhook. */
export function filedUnlinked(a: Annotation): string[] {
  const f = a.extensions?.filed;
  return Array.isArray(f) ? f.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * The notes, of those being deleted, whose record at `handlerName` (a Jira issue) can go with
 * them: not a flow's steps, which are filed in the flow's issue, and not a record shared with
 * notes that stay (one issue per batch).
 */
export function filedToDelete(deleting: readonly Annotation[], all: readonly Annotation[], handlerName: string): Annotation[] {
  const ids = new Set(deleting.map((a) => a.id));
  return deleting.filter((a) => {
    const link = filedLinks(a)[handlerName];
    // A teammate's issue the user picked: deleting their copy never deletes the teammate's issue.
    if (!link || a.flow || a.extensions?.picked) return false;
    return !all.some((o) => !ids.has(o.id) && filedLinks(o)[handlerName] === link);
  });
}

/**
 * Without a handler: a draft not sent to a two-way handler, and not filed anywhere (a Jira
 * issue, or a Slack webhook post with no link). Clipboard copies stay drafts, as in Phase 1.
 *
 * With a handler: whether the note still needs sending there. A handler that files notes
 * (`files`) or is two-way takes every note it hasn't had yet, even one filed elsewhere,
 * so one note can go to several destinations. Other handlers (the clipboard) take drafts.
 * A flow's steps never go to a handler that files notes: they're filed with their flow.
 */
export function isUnsent(a: Annotation, handler?: Pick<Handler, 'name' | 'twoWay' | 'files'>): boolean {
  // A flow's steps are filed with the flow, as one issue, never one by one.
  if (a.flow && handler?.files) return false;
  const draft = a.status === 'draft' && Object.keys(filedLinks(a)).length === 0 && filedUnlinked(a).length === 0;
  if (!handler || !(handler.files || handler.twoWay)) return draft;
  return !(a.sentTo ?? []).includes(handler.name) && !filedLinks(a)[handler.name];
}

/** The annotation after one successful handler result. Returns it unchanged for a failed result. */
export function applyResult(a: Annotation, handler: { name: string; twoWay: boolean }, r: Pick<AnnotationResult, 'ok' | 'link' | 'extensions' | 'filed'>): Annotation {
  if (!r.ok) return a;
  const next: Annotation = { ...a, sentTo: [...new Set([...(a.sentTo ?? []), handler.name])] };
  if (handler.twoWay) next.status = 'pending';
  if (r.extensions || r.link) {
    next.extensions = { ...a.extensions, ...r.extensions };
    if (r.link) next.extensions.links = { ...filedLinks(a), [handler.name]: r.link };
  }
  if (r.filed && !r.link) next.extensions = { ...next.extensions, filed: [...new Set([...filedUnlinked(a), handler.name])] };
  return next;
}
