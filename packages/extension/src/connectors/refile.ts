// Improve on a sent note: rewrites the issue it was filed as (title, description, severity)
// from the note as the tester confirmed it. Shared by the trackers' worker parts.

import { toMarkdown, type Annotation, type Handler, type HandlerResult, type NoteReport } from '@agentic-ui/core';
import type { ActionContext } from './types.js';

/** The worker action behind `Connector.refile`: `{ notes, was }`, the notes as they are now and their ticket fields before, by id. */
export function refileAction(handler: Handler) {
  return async (ctx: ActionContext, { notes, was }: Record<string, unknown>): Promise<HandlerResult> => {
    if (!handler.refile) return { ok: false, message: 'This destination can\'t update what it filed.' };
    const batch = (Array.isArray(notes) ? notes : []) as Annotation[];
    return handler.refile(batch, { config: await ctx.config(), toMarkdown }, (was && typeof was === 'object' ? was : {}) as Record<string, NoteReport | undefined>);
  };
}
