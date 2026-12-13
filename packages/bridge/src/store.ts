import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Annotation, AnnotationStatus } from '@agentic-ui/core';

export const MAX_BATCH = 200;

export function isAnnotation(v: unknown): v is Annotation {
  const a = v as Annotation;
  return (
    !!a && typeof a === 'object' && a.schemaVersion === 1 &&
    typeof a.id === 'string' && a.id.length > 0 && a.id.length <= 100 &&
    typeof a.comment === 'string' && !!a.target && typeof a.target === 'object' && !!a.page
  );
}

/** The bridge's copy of sent annotations, kept in a git-ignored file so they survive restarts. */
export class FileStore {
  private readonly items = new Map<string, Annotation>();

  constructor(private readonly file: string) {
    this.load();
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8')) as { annotations?: unknown[] };
      for (const a of data.annotations ?? []) if (isAnnotation(a)) this.items.set(a.id, a);
    } catch {
      // Keep the unreadable file for inspection and start empty.
      renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
    }
  }

  private save(): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, annotations: [...this.items.values()] }, null, 2)}\n`);
    renameSync(tmp, this.file); // atomic: a crash never leaves a half-written file
  }

  /** Adds annotations not seen before, as `pending`. Returns the ones added. */
  add(batch: Annotation[], normalize: (a: Annotation) => Annotation = (a) => a): Annotation[] {
    const added: Annotation[] = [];
    for (const a of batch) {
      if (this.items.has(a.id)) continue;
      const stored = { ...normalize(a), status: 'pending' as const };
      this.items.set(a.id, stored);
      added.push(stored);
    }
    if (added.length > 0) this.save();
    return added;
  }

  get(id: string): Annotation | undefined {
    return this.items.get(id);
  }

  list(statuses?: AnnotationStatus[]): Annotation[] {
    const all = [...this.items.values()];
    return statuses ? all.filter((a) => statuses.includes(a.status)) : all;
  }

  /** Changes one annotation and saves. */
  update(id: string, fn: (a: Annotation) => Annotation): Annotation | undefined {
    const a = this.items.get(id);
    if (!a) return undefined;
    const next = fn(a);
    this.items.set(id, next);
    this.save();
    return next;
  }

  setStatus(id: string, status: AnnotationStatus, reply?: string): Annotation | undefined {
    const a = this.items.get(id);
    if (!a) return undefined;
    const next: Annotation = { ...a, status };
    if (reply !== undefined) next.reply = reply;
    this.items.set(id, next);
    this.save();
    return next;
  }
}
