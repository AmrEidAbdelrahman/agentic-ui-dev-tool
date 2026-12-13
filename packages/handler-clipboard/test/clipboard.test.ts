import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureElement, createAnnotation, pageInfo, toMarkdown, type Annotation } from '@agentic-ui/core';
import { clipboard, DEFAULT_PREAMBLE, formatForClipboard } from '../src/index.js';

const ctx = { toMarkdown };

async function note(comment: string): Promise<Annotation> {
  document.body.innerHTML = '<button data-testid="apply">Apply</button>';
  const el = (await captureElement(document.querySelector('button')!))!;
  return createAnnotation({ comment, page: pageInfo(window), target: { kind: 'element', elements: [el] } });
}

function mockClipboard(impl: (text: string) => Promise<void>) {
  const writeText = vi.fn(impl);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  return writeText;
}

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  (document as { execCommand?: unknown }).execCommand = undefined;
});

afterEach(() => vi.restoreAllMocks());

describe('formatForClipboard', () => {
  it('puts the preamble before the shared markdown', async () => {
    const a = await note('Bigger');
    const text = formatForClipboard([a], ctx);
    expect(text.startsWith(`${DEFAULT_PREAMBLE}\n\n## UI annotations (1)`)).toBe(true);
    expect(text).toContain(toMarkdown([a]));
  });

  it('can drop the preamble and append JSON', async () => {
    const a = await note('Bigger');
    const text = formatForClipboard([a], ctx, { preamble: false, includeJson: true });
    expect(text.startsWith('## UI annotations (1)')).toBe(true);
    const json = text.slice(text.indexOf('```json\n') + 8, text.lastIndexOf('\n```'));
    expect(JSON.parse(json)).toEqual([a]);
  });
});

describe('clipboard handler', () => {
  it('declares itself as a one-way handler for schema v1', () => {
    expect(clipboard()).toMatchObject({ name: 'clipboard', label: 'Copy', schemaVersions: [1], twoWay: false });
    expect(clipboard({ label: 'Copy for agent' }).label).toBe('Copy for agent');
  });

  it('writes with the Clipboard API', async () => {
    const writeText = mockClipboard(async () => {});
    const a = await note('Bigger');
    const res = await clipboard().send([a], ctx);
    expect(res).toEqual({ ok: true, message: 'Copied 1 note. Paste them into your agent.' });
    expect(writeText).toHaveBeenCalledWith(formatForClipboard([a], ctx));
  });

  it('falls back to execCommand when the Clipboard API is refused', async () => {
    mockClipboard(async () => { throw new DOMException('denied', 'NotAllowedError'); });
    let copied = '';
    document.execCommand = vi.fn(() => {
      copied = (document.activeElement as HTMLTextAreaElement).value;
      return true;
    });
    const a = await note('Bigger');
    expect((await clipboard().send([a, a], ctx)).message).toBe('Copied 2 notes. Paste them into your agent.');
    expect(copied).toBe(formatForClipboard([a, a], ctx));
    expect(document.querySelector('textarea')).toBeNull(); // cleaned up
  });

  it('reports failure when nothing can copy', async () => {
    const a = await note('Bigger');
    const handler = clipboard();
    expect(await handler.available!()).toBe(false);
    expect(await handler.send([a], ctx)).toEqual({ ok: false, message: "Couldn't copy: the browser blocked clipboard access." });
  });
});
