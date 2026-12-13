import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { flowNoteData, flowNoteId, inspectFlow, toMarkdown, type Annotation, type AnnotationStatus } from '@agentic-ui/core';
import { BridgeError } from './client.js';
import { eventText } from './events.js';
import { ASK_WAIT_SECONDS, type BridgeSession } from './session.js';

/** How any MCP-speaking agent works with the tools below. Drivers add what's particular to their agent. */
export const BASE_INSTRUCTIONS =
  'Annotations are UI change requests the developer made by clicking elements in their running app. ' +
  'Each has a comment, the element (selector and text), and usually the React component, its call site and source file. ' +
  'Call list_pending, fix each one in code, then call resolve with a one-line summary of the change, or dismiss with a reason. ' +
  'If a file location is missing or stale, search the codebase for the element details. Use acknowledge to reply before a long fix.\n\n' +
  'A recorded flow arrives as one annotation titled "Recorded flow" (ID flow-…): the developer\'s description of what went wrong, the errors, ' +
  'warnings and failed requests logged on the page while recording, and the path of the video in the project. Its numbered steps are ' +
  'separate annotations that name the flow ("Flow step: N of recorded flow flow-…"). Read the flow first, fix what it describes using ' +
  'the steps\' elements and sources, then resolve the flow and its steps. When the flow has a "Replay:" line, it was recorded with the ' +
  'page\'s DOM too: call inspect_flow with its ID first for what was clicked and what changed after, and with a step for the page\'s HTML then.';

export const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const failure = (err: unknown) => ({ ...text(`Bridge error: ${err instanceof Error ? err.message : String(err)}`), isError: true });

/** Notes as Markdown, for a tool result or a pushed event. */
export function describe(list: Annotation[], intro: string): string {
  return [
    intro,
    toMarkdown(list).trimEnd(),
    'When a note is done, call resolve with its ID and a one-line summary, or dismiss with a reason. get_annotation returns the full JSON.',
  ].join('\n\n');
}

export interface ToolOptions {
  /** What ask_developer returns when the developer hasn't answered in time; says how the answer will reach the agent. */
  laterAnswer?: (id: string) => string;
  /**
   * The longest any tool waits, for agents that time tool calls out: it caps watch's timeout
   * and how long ask_developer waits for an answer. Default: watch 60 seconds, ask_developer 10 minutes.
   */
  maxWaitSeconds?: number;
  /**
   * Adds what the developer sent since the last call to the end of every tool result, for
   * agents the bridge can't push to. Off for drivers that push (they'd get it twice).
   */
  appendInbox?: boolean;
}

/** Where developer messages appear in tool results with `appendInbox`; drivers' instructions name it. */
export const INBOX_HEADING = 'From the developer, in the browser:';

const defaultLater = () => 'No answer yet. The question stays on the note\'s pin in the browser. Work on other notes or end your turn meanwhile.';

/** Runs an MCP server over stdio; `closed` settles when the agent disconnects. */
export async function serveStdio(server: McpServer): Promise<{ closed: Promise<void> }> {
  await server.connect(new StdioServerTransport());
  const closed = new Promise<void>((resolve) => {
    server.server.onclose = () => resolve();
    process.stdin.on('close', () => resolve());
  });
  return { closed };
}

/** The annotation tools, for any driver whose agent speaks MCP. */
export function registerAnnotationTools(server: McpServer, session: BridgeSession, opts: ToolOptions = {}): void {
  const laterAnswer = opts.laterAnswer ?? defaultLater;
  const watchMax = Math.min(60, opts.maxWaitSeconds ?? 60);
  const askWait = Math.min(ASK_WAIT_SECONDS, opts.maxWaitSeconds ?? ASK_WAIT_SECONDS);

  const withInbox = async (result: CallToolResult): Promise<CallToolResult> => {
    if (!opts.appendInbox) return result;
    const texts = (await session.inbox().catch(() => [])).map(eventText).filter((t): t is string => !!t);
    if (texts.length === 0) return result;
    return { ...result, content: [...result.content, { type: 'text', text: `${INBOX_HEADING}\n\n${texts.join('\n\n---\n\n')}` }] };
  };
  // Every tool goes through here, so each result can carry the developer's messages.
  const register = ((name: string, config: unknown, cb: (...args: unknown[]) => Promise<CallToolResult>) =>
    (server.registerTool as (n: string, c: unknown, f: unknown) => unknown)(name, config, async (...args: unknown[]) => withInbox(await cb(...args)))
  ) as unknown as McpServer['registerTool'];

  const setStatus = async (id: string, status: AnnotationStatus, reply: string | undefined, verb: string) => {
    try {
      await session.setStatus(id, status, reply);
      return text(`Marked ${id} as ${verb}. The developer's toolbar now shows it${reply ? ' with your note' : ''}.`);
    } catch (err) {
      if (err instanceof BridgeError && err.status === 409) {
        return text(`Not acknowledged: ${err.message.replace(/\.+$/, '')}. Skip ${id} unless the developer asks you to take it over.`);
      }
      return failure(err);
    }
  };

  register('list_pending', {
    title: 'List pending UI annotations',
    description: 'Lists UI annotations the developer sent from the browser that are not resolved or dismissed yet.',
    annotations: { readOnlyHint: true },
  }, async () => {
    try {
      const annotations = await session.pending();
      if (annotations.length === 0) return text('No pending annotations. The developer can send some from the toolbar in their app.');
      return text(describe(annotations, `${annotations.length} annotation${annotations.length === 1 ? '' : 's'} waiting:`));
    } catch (err) {
      return failure(err);
    }
  });

  register('get_annotation', {
    title: 'Get one annotation',
    description: 'Returns one annotation in full as JSON: element details, grep anchors, component hierarchy and source locations, plus its screenshot when there is one.',
    inputSchema: { id: z.string().describe('Annotation ID from list_pending') },
    annotations: { readOnlyHint: true },
  }, async ({ id }) => {
    try {
      const annotation = await session.get(id);
      const result: { content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> } = text(JSON.stringify(annotation, null, 2));
      const image = session.screenshot(annotation);
      if (image) result.content.push(image, { type: 'text', text: 'The screenshot shows the viewport when the note was written; the selected element is outlined.' });
      const more = session.moreScreenshots(annotation);
      if (more.length) result.content.push(...more, { type: 'text', text: `${more.length === 1 ? 'This screenshot was' : `These ${more.length} screenshots were`} taken later, from the note's menu.` });
      return result;
    } catch (err) {
      return failure(err);
    }
  });

  register('inspect_flow', {
    title: 'Inspect a recorded flow\'s replay',
    description: 'For a flow recorded with "Video + replay": reads the page\'s recorded DOM. Without step or at_ms, returns the timeline: page loads, ' +
      'what was clicked and typed (inputs masked), what changed on the page in the 2 seconds after each click (classes, text, elements added ' +
      'or removed), the developer\'s steps and the errors and failed requests. With step or at_ms, returns the page\'s HTML at that moment, ' +
      'around the step\'s element or a selector.',
    inputSchema: {
      id: z.string().describe('The flow\'s annotation ID (flow-…), or the recording ID'),
      step: z.number().int().min(1).optional().describe('A step number: the page when the developer picked that step\'s element'),
      at_ms: z.number().int().min(0).optional().describe('Or a time, in ms from the start of the recording'),
      selector: z.string().max(300).optional().describe('Only these elements, e.g. ".filter-panel" or "ul.results > li" (tag, #id, .class, [attr="value"], spaces and >)'),
      around: z.number().int().min(0).max(10).optional().describe('Levels of parent elements to include around each match. Default 2'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ id, step, at_ms, selector, around }) => {
    try {
      const annotation = await session.get(id.startsWith('flow-') ? id : flowNoteId(id));
      if (!flowNoteData(annotation)) return text(`${id} is not a recorded flow.`);
      const file = session.flowReplay(annotation);
      if (!file) return text('This flow has no replay: it was recorded as video only (or its replay file is gone). Use the video path in the flow instead.');
      return text(inspectFlow(file, { ...(step !== undefined ? { step } : {}), ...(at_ms !== undefined ? { at: at_ms } : {}), ...(selector ? { selector } : {}), ...(around !== undefined ? { around } : {}) }));
    } catch (err) {
      return failure(err);
    }
  });

  register('watch', {
    title: 'Wait for new annotations',
    description: `Waits up to timeout_seconds (max ${watchMax}) for the developer to send new annotations and returns them. Returns an empty result on timeout; call it again to keep waiting.`,
    inputSchema: { timeout_seconds: z.number().int().min(1).max(watchMax).optional().describe(`How long to wait, 1-${watchMax} seconds. Default ${watchMax}.`) },
    annotations: { readOnlyHint: true },
  }, async ({ timeout_seconds }) => {
    const seconds = timeout_seconds ?? watchMax;
    try {
      const annotations = await session.watch(seconds);
      if (annotations.length === 0) return text(`No new annotations${opts.appendInbox ? ' yet' : ` in ${seconds} seconds`}. Call watch again to keep waiting.`);
      return text(describe(annotations, `${annotations.length} new annotation${annotations.length === 1 ? '' : 's'}:`));
    } catch (err) {
      return failure(err);
    }
  });

  register('pair_extension', {
    title: 'Pair the Chrome extension',
    description: 'Creates a one-time code that pairs the Agentic UI Chrome extension with this project\'s bridge. Use only when the developer asks to pair or connect the extension.',
  }, async () => {
    try {
      const code = await session.pairingCode();
      return text([
        `Pairing code: ${code}`,
        'Show the developer this code exactly. In Chrome, they open the Agentic UI extension\'s settings, choose their localhost site, enter the code under "Claude Code bridge" and click Pair.',
        'The code works once and expires in 5 minutes.',
      ].join('\n\n'));
    } catch (err) {
      return failure(err);
    }
  });

  register('acknowledge', {
    title: 'Acknowledge an annotation',
    description: 'Marks an annotation as seen, optionally with a reply the developer sees on the pin (for example a question or a plan).',
    inputSchema: { id: z.string(), reply: z.string().max(4000).optional() },
  }, async ({ id, reply }) => setStatus(id, 'acknowledged', reply, 'acknowledged'));

  register('ask_developer', {
    title: 'Ask the developer about a note',
    description:
      'Asks the developer a question about one annotation. It appears on the note\'s pin in their browser, with the options as buttons, ' +
      `and they can also type an answer. Waits for the answer (up to ${askWait >= 120 ? `${Math.round(askWait / 60)} minutes` : `${askWait} seconds`}) and returns it. Use it instead of asking in the terminal.`,
    inputSchema: {
      id: z.string().describe('Annotation ID'),
      question: z.string().min(1).max(4000),
      options: z.array(z.string().min(1).max(200)).max(6).optional().describe('Short answers the developer can pick, e.g. ["Primary blue", "Keep it gray"]'),
    },
  }, async ({ id, question, options }, extra) => {
    try {
      const outcome = await session.ask(id, question, options, extra.signal, askWait);
      if (outcome.kind === 'answered') return text(`The developer answered: ${outcome.text}`);
      if (outcome.kind === 'withdrawn') return text('The question was withdrawn (the note was closed) before the developer answered.');
      return text(laterAnswer(id));
    } catch (err) {
      if (err instanceof BridgeError && err.status === 409) return text(`Not asked: ${err.message.replace(/\.+$/, '')}.`);
      return failure(err);
    }
  });

  register('reply', {
    title: 'Message the developer',
    description:
      'Sends a message to the developer\'s browser, in the extension\'s side panel. Use it to answer a message the developer ' +
      'wrote there, or to tell them something they should see while they test in the browser.',
    inputSchema: { text: z.string().min(1).max(8000) },
  }, async ({ text: message }) => {
    try {
      await session.reply(message);
      return text('Sent. The developer sees it in the browser.');
    } catch (err) {
      return failure(err);
    }
  });

  register('resolve', {
    title: 'Resolve an annotation',
    description: 'Marks an annotation as fixed, with a one-line summary of the change. The developer sees it on the pin.',
    inputSchema: { id: z.string(), summary: z.string().min(1).max(4000) },
  }, async ({ id, summary }) => setStatus(id, 'resolved', summary, 'resolved'));

  register('dismiss', {
    title: 'Dismiss an annotation',
    description: 'Closes an annotation without a change, with the reason. The developer sees it on the pin.',
    inputSchema: { id: z.string(), reason: z.string().min(1).max(4000) },
  }, async ({ id, reason }) => setStatus(id, 'dismissed', reason, 'dismissed'));

  // ---- Ticket drafts: a tester's Improve, answered by this agent instead of a model API ----

  register('get_ticket_request', {
    title: 'Read a ticket draft request',
    description:
      'Returns what a tester asked you to write up as a ticket (a ticket_request event names the request_id): how to write it, ' +
      'the note with its page details, its screenshot, and the JSON format to answer in. Writing only: change no code or files. ' +
      'Then call submit_ticket_draft.',
    inputSchema: { request_id: z.string().min(1).max(64) },
    annotations: { readOnlyHint: true },
  }, async ({ request_id }) => {
    try {
      const r = await session.ticketRequest(request_id);
      const shot = r.image ? /^data:(image\/(?:png|jpeg|webp));base64,(.*)$/.exec(r.image) : null;
      const parts = [
        `Ticket request ${request_id}. Write the ticket the way these instructions say; change no code or files.`,
        r.system,
        r.user,
        r.schema
          ? `Answer by calling submit_ticket_draft with request_id "${request_id}" and ticket set to one JSON object matching this JSON Schema (every property present; use "" or [] when there is nothing to say):\n${JSON.stringify(r.schema)}`
          : `Answer by calling submit_ticket_draft with request_id "${request_id}" and the ticket as JSON.`,
      ];
      return { content: [{ type: 'text' as const, text: parts.join('\n\n') }, ...(shot ? [{ type: 'image' as const, mimeType: shot[1]!, data: shot[2]! }] : [])] };
    } catch (err) {
      if (err instanceof BridgeError && (err.status === 404 || err.status === 410)) return text(`Nothing to do: ${err.message}.`);
      return failure(err);
    }
  });

  register('submit_ticket_draft', {
    title: 'Hand a drafted ticket back',
    description:
      'Sends the ticket you drafted for a get_ticket_request back to the tester\'s browser, where they check it before it is filed. ' +
      'ticket is the JSON object in the requested format. If you can\'t draft it, pass error with the reason instead.',
    inputSchema: {
      request_id: z.string().min(1).max(64),
      ticket: z.union([z.string(), z.record(z.string(), z.unknown())]).optional().describe('The ticket as a JSON object (or its JSON text).'),
      error: z.string().max(2000).optional().describe('Why there is no draft, instead of ticket.'),
    },
  }, async ({ request_id, ticket, error }) => {
    try {
      const json = typeof ticket === 'string' ? ticket.trim() : ticket ? JSON.stringify(ticket) : '';
      if (json) {
        try { JSON.parse(json); } catch { return { ...text('ticket isn\'t valid JSON. Send it again as one JSON object in the requested format.'), isError: true }; }
        await session.submitTicket(request_id, { text: json });
        return text('Sent. The tester sees the draft in the browser and decides whether to use it. Nothing else to do for this request.');
      }
      if (error) { await session.submitTicket(request_id, { error }); return text('Told the tester there is no draft.'); }
      return { ...text('Pass ticket (the JSON object) or error.'), isError: true };
    } catch (err) {
      if (err instanceof BridgeError && (err.status === 404 || err.status === 410)) return text(`Not sent: ${err.message}. Nothing else to do for this request.`);
      return failure(err);
    }
  });
}
