import { describe, expect, it } from 'vitest';
import type { Annotation } from '@agentic-ui/core';
import { askChanges, askNotification, notificationId, parseNotificationId } from '../src/ask-notify.js';

const note = (id: string, ask?: Annotation['ask'], comment = 'Make it blue'): Annotation => ({
  schemaVersion: 1, id, createdAt: '2026-11-17T00:00:00Z', comment, status: 'acknowledged',
  page: { url: 'http://localhost:5173/settings', title: '', viewport: { width: 1, height: 1, dpr: 1 }, colorScheme: 'light' },
  target: { kind: 'element', elements: [] }, ...(ask ? { ask } : {}),
});
const q1 = { id: 'q1', kind: 'question' as const, text: 'Which blue?' };
const p1 = { id: 'p1', kind: 'permission' as const, text: 'Claude wants to use Bash: Run tests' };

describe('agent question notifications', () => {
  it('round-trips notification ids, even with | in the parts', () => {
    const ref = { origin: 'http://localhost:5173', note: 'a|b', ask: 'q 1' };
    expect(parseNotificationId(notificationId(ref))).toEqual(ref);
    expect(parseNotificationId('flow-123')).toBeNull();
  });

  it('finds questions that appeared and ones that went away', () => {
    const o = 'http://localhost:5173';
    expect(askChanges(o, undefined, [note('a', q1), note('b')])).toEqual({ added: [note('a', q1)], gone: [] });
    // The same question written again (another tab, a sync) is not new.
    expect(askChanges(o, [note('a', q1)], [note('a', q1, 'edited')])).toEqual({ added: [], gone: [] });
    // Answered, and a new permission request on the same note.
    expect(askChanges(o, [note('a', q1)], [note('a', p1)])).toEqual({ added: [note('a', p1)], gone: [{ origin: o, note: 'a', ask: 'q1' }] });
    expect(askChanges(o, [note('a', p1)], null)).toEqual({ added: [], gone: [{ origin: o, note: 'a', ask: 'p1' }] });
  });

  it('words a question and a permission request, with Allow and Deny on the latter', () => {
    const q = askNotification(note('a', q1), q1, 'Claude Code');
    expect(q).toMatchObject({ title: 'Claude Code asks', message: 'Which blue?', contextMessage: 'On your note: Make it blue', requireInteraction: true });
    expect(q.buttons).toBeUndefined();
    const p = askNotification(note('a', p1, 'x'.repeat(200)), p1, 'Coding agent');
    expect(p.title).toBe('Your coding agent needs your OK');
    expect(p.buttons).toEqual([{ title: 'Allow' }, { title: 'Deny' }]);
    expect(p.contextMessage!.length).toBe(120);
  });
});
