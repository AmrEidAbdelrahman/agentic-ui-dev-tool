import type { Annotation, Handler, HandlerContext, HandlerResult } from '@agentic-ui/core';

export const DEFAULT_PREAMBLE =
  'Fix these UI issues, noted on the running app. File locations come from a dev build; ' +
  'if one has moved, search for the element details instead.';

export interface ClipboardOptions {
  /** Button text in the toolbar. Default "Copy". */
  label?: string;
  /** A line placed before the notes, for pasting into an agent. `false` leaves it out. */
  preamble?: string | false;
  /** Also append the raw annotations as a fenced JSON block. Default false. */
  includeJson?: boolean;
}

/** The exact text the handler copies. Exported so other tools can produce the same output. */
export function formatForClipboard(batch: Annotation[], ctx: HandlerContext, options: ClipboardOptions = {}): string {
  const preamble = options.preamble === undefined ? DEFAULT_PREAMBLE : options.preamble;
  const parts = [preamble ? `${preamble}\n` : '', ctx.toMarkdown(batch)];
  if (options.includeJson) parts.push(`\n\`\`\`json\n${JSON.stringify(batch, null, 2)}\n\`\`\`\n`);
  return parts.join('\n').replace(/^\n+/, '');
}

/**
 * The async Clipboard API needs a secure context (localhost or https). A dev
 * server opened by IP address isn't one, so fall back to execCommand('copy').
 */
async function writeText(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // permission denied or document not focused: try the fallback
    }
  }
  if (!legacyCopy(text)) throw new Error('the browser blocked clipboard access');
}

function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const previous = document.activeElement as HTMLElement | null;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('data-agentic-ui-ignore', '');
  area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
  document.body.append(area);
  area.focus({ preventScroll: true });
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  previous?.focus?.();
  return ok;
}

function canCopy(): boolean {
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') return true;
  return typeof document !== 'undefined' && typeof (document as { execCommand?: unknown }).execCommand === 'function';
}

/** Copies the batch as agent-ready markdown, to paste into any coding agent. */
export function clipboard(options: ClipboardOptions = {}): Handler {
  return {
    name: 'clipboard',
    label: options.label ?? 'Copy',
    schemaVersions: [1],
    twoWay: false,
    available: async () => canCopy(),
    async send(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      try {
        await writeText(formatForClipboard(batch, ctx, options));
        return { ok: true, message: `Copied ${batch.length} note${batch.length === 1 ? '' : 's'}. Paste them into your agent.` };
      } catch (err) {
        return { ok: false, message: `Couldn't copy: ${err instanceof Error ? err.message : String(err)}.` };
      }
    },
  };
}
