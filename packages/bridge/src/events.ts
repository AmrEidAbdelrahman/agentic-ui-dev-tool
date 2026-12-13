import type { SessionEvent } from './server.js';

// What the developer sent a session, worded for the agent. Drivers that push use the
// text and the tag attributes (meta); drivers that can't push add the text to tool results.

/** The channel event for the developer's answer to an ask_developer question that stopped waiting. */
export function answerEvent(e: Extract<SessionEvent, { type: 'answer' }>): { content: string; meta: Record<string, string> } {
  return {
    content: `The developer answered your question about annotation ${e.annotation}.\n\nQuestion: ${e.question}\n\nAnswer: ${e.answer}\n\nCarry on with that note.`,
    meta: { kind: 'answer', annotation_id: e.annotation },
  };
}

/** The channel event for a message the developer wrote in the side panel. */
export function messageEvent(e: Extract<SessionEvent, { type: 'message' }>): { content: string; meta: Record<string, string> } {
  if (e.annotation) {
    return {
      content:
        `The developer added a follow-up to annotation ${e.annotation}${e.comment ? ` ("${e.comment}")` : ''}:\n\n${e.text}\n\n` +
        'Call acknowledge with its ID, act on the follow-up (get_annotation has the whole conversation), then resolve it again with a summary, ' +
        'or reply with acknowledge if it only needs an answer.',
      meta: { kind: 'followup', annotation_id: e.annotation },
    };
  }
  return {
    content: `The developer wrote to you from the browser:\n\n${e.text}\n\nAnswer with the reply tool so they see it there.`,
    meta: { kind: 'message' },
  };
}

/** The event for a ticket draft Improve asked for: a tester's note to write up, not to fix. */
export function draftEvent(e: Extract<SessionEvent, { type: 'draft' }>): { content: string; meta: Record<string, string> } {
  return {
    content:
      `A tester asked you to write a ticket for their UI note (request ${e.id}): "${e.comment}" on ${e.page}.\n\n` +
      'This is writing only: do not change any code or files for it. Call get_ticket_request with this request_id for the note, its screenshot ' +
      'and the format, then call submit_ticket_draft with the ticket as JSON. They are waiting in the browser, so do it before other work.',
    // Tag attribute names must be identifiers (no hyphens), or Claude Code drops them.
    meta: { kind: 'ticket_request', request_id: e.id },
  };
}

/** The agent's text for one inbox event; null for ones a driver handles itself (permission verdicts). */
export function eventText(e: SessionEvent): string | null {
  if (e.type === 'answer') return answerEvent(e).content;
  if (e.type === 'message') return messageEvent(e).content;
  if (e.type === 'draft') return draftEvent(e).content;
  return null;
}
