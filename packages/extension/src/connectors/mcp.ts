import { statusStream } from '@agentic-ui/handler-mcp';
import { bridgeKey, DEFAULT_AGENT, isLocal, PAIR_COMMAND, pairedBridge, requestOrigins, send, SETUP_AGENTS, SETUP_COMMAND } from '../shared.js';
import { h, status } from '../ui.js';
import type { Connector } from './types.js';

const call = <T>(origin: string, action: string, args?: Record<string, unknown>) =>
  send<T>({ type: 'connector-action', connector: 'mcp', action, origin, ...(args ? { args } : {}) });

/**
 * The pairing block for a localhost site. It appears in the site's form and on the
 * coding agent settings page, so it redraws itself whenever the pairing changes.
 */
async function bridgeBlock(origin: string): Promise<HTMLElement> {
  const box = h('div', { class: 'field' });
  const render = async () => box.replaceChildren(...(await bridgeContent(origin)));
  let shown = false;
  const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    // Stop listening once the block has been shown and then removed (e.g. its site was).
    if (box.isConnected) shown = true;
    else if (shown) { chrome.storage.onChanged.removeListener(onChange); return; }
    if (area === 'local' && bridgeKey(origin) in changes) void render();
  };
  chrome.storage.onChanged.addListener(onChange);
  await render();
  return box;
}

async function bridgeContent(origin: string): Promise<Node[]> {
  const head = h('span', {}, 'Coding agent bridge');
  const paired = await pairedBridge(origin);
  if (paired) {
    return [head, h('div', { class: 'row' },
      h('span', { class: 'status ok' }, `Paired with ${paired.project || 'a project'} (port ${paired.port}).`),
      h('button', { type: 'button', class: 'btn sm ghost', onclick: () => void call(origin, 'unpair') }, 'Unpair'))];
  }
  const out = h('div', { class: 'status', role: 'status' });
  const code = h('input', { type: 'text', placeholder: '47213-583914', 'aria-label': 'Pairing code', inputmode: 'numeric' });
  const pair = () => {
    const ask = requestOrigins(['http://127.0.0.1/*']);
    void ask.then(async (granted) => {
      if (!granted) { status(out, 'Chrome needs access to 127.0.0.1 to reach the bridge.', false); return; }
      const r = await call<{ ok: boolean; project?: string; message?: string }>(origin, 'pair', { code: code.value });
      if (!r.ok) status(out, r.message ?? 'Pairing failed.', false);
      // On success the stored pairing changes and the block redraws.
    });
  };
  // Enter pairs, and doesn't submit a form the block sits in.
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pair(); } });
  return [head,
    h('span', { class: 'help' }, 'In your project, get a code: in Claude Code run ', h('code', {}, '/agentic-ui:pair'),
      '; with Codex, Cursor or another agent set up (see Settings → Coding agent), ask it to "pair the extension", or run ', h('code', {}, PAIR_COMMAND), '. Enter the code here.'),
    h('div', { class: 'row' }, h('div', { style: 'flex:1' }, code), h('button', { type: 'button', class: 'btn primary', onclick: pair }, 'Pair')),
    out];
}

/** How to connect a coding agent, at the top of its settings page. */
function guide(): HTMLElement {
  const step = (...c: Array<Node | string>) => h('li', {}, ...c);
  return h('div', { class: 'card stack' },
    h('p', {}, 'Send notes to the coding agent running in your project: Claude Code, Codex, Grok Build, Gemini CLI, Cursor, GitHub Copilot, or any agent that speaks MCP. It fixes them in the code, answers on the pin, and resolves it when done. Each localhost site pairs with one project.'),
    h('h3', {}, 'Claude Code'),
    h('ol', { class: 'steps' },
      step('Install the ', h('strong', {}, 'agentic-ui'), ' Claude Code plugin. You do this once per machine.'),
      step('In your project, start Claude Code with the plugin as a channel, so notes arrive on their own:',
        h('code', { class: 'block' }, 'claude --dangerously-load-development-channels plugin:agentic-ui@agentic-ui')),
      step('Run ', h('code', {}, '/agentic-ui:pair'), ' and enter the code it shows under your site below.')),
    h('h3', {}, SETUP_AGENTS.map((a) => a.label).join(', ')),
    h('ol', { class: 'steps' },
      step('Set the agent up once per machine (Node.js 20 or later). For example, for Codex:',
        h('code', { class: 'block' }, `${SETUP_COMMAND} codex`),
        h('span', { class: 'help' }, `Or ${SETUP_AGENTS.filter((a) => a.arg !== 'codex').map((a) => a.arg).join(', ')}. Cursor and Copilot are set up per project: run it in the project.`)),
      step('Restart the agent in your project and ask it to "pair the extension" (or run ', h('code', {}, PAIR_COMMAND), '), then enter the code under your site below.'),
      step('Ask the agent to "fix my UI notes". These agents can\'t be sent notes on their own: say "keep going" and it watches for more.')),
    h('p', { class: 'help' }, `Another MCP client: add a server that runs node ~/.agentic-ui/bin/bridge.mjs mcp --agent mcp in the project (after setting up any agent once, so the file is there).`));
}

/**
 * The coding agent (Claude Code, Codex, Cursor…) through the local bridge the site is paired
 * with. Pages name it after the agent connected (see content.ts). Sending is in mcp.worker.ts.
 */
export const mcpConnector: Connector = {
  name: 'mcp',
  label: `Send to ${DEFAULT_AGENT.toLowerCase()}`,
  title: DEFAULT_AGENT,
  twoWay: true,
  runs: 'worker',
  kind: 'agent',
  sendNow: true,
  flow: { action: 'file-flow' },
  page(h, ctx) {
    // The service worker can't hold an EventSource, so the page holds the stream,
    // with a short-lived URL: the bridge token never reaches the page.
    const stream = statusStream(() => ctx.call<string>('stream-url'));
    return {
      ...h,
      onUpdate: (cb) => stream.subscribe(cb),
      sync: (ids) => ctx.call('sync', { ids }),
      answer: async (id, answer) => { await ctx.call('answer', { id, ...answer }); },
      followUp: (id, text) => ctx.call('followup', { id, text }),
    };
  },
  describe(a) {
    const ask = a.ask;
    // A sent note takes follow-ups for as long as it exists.
    if (!ask) return a.sentTo?.includes('mcp') ? { input: { label: 'Follow-up', placeholder: 'Add a follow-up for the agent', action: 'followup', button: 'Send' } } : {};
    if (ask.kind === 'permission') {
      return {
        info: [`The agent needs your OK: ${ask.text}`, ...(ask.detail ? [`Details: ${ask.detail}`] : [])],
        actions: [{ label: 'Deny', action: 'answer', args: { behavior: 'deny' } }, { label: 'Allow', action: 'answer', args: { behavior: 'allow' } }],
      };
    }
    return {
      info: [`The agent asks: ${ask.text}`],
      actions: (ask.options ?? []).map((o) => ({ label: o, action: 'answer', args: { text: o } })),
      input: { label: 'Answer', placeholder: ask.options?.length ? 'Or type an answer' : 'Your answer', action: 'answer', button: 'Reply' },
    };
  },
  siteBlock: async (origin) => (isLocal(origin) ? bridgeBlock(origin) : null),
  guide,
  siteStatus: {
    get: async (origin) => (isLocal(origin) ? ((await pairedBridge(origin)) ? { text: 'paired', ok: true } : { text: 'not paired', ok: false }) : null),
    changesWith: (key) => key.startsWith(bridgeKey('')),
  },
  noSites: 'Coding agents pair with sites on localhost, such as http://localhost:5173.',
};
