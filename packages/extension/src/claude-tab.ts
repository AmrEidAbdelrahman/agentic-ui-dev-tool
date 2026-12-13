// The side panel's agent tab (named after the agent, e.g. "Codex"): the sessions the paired bridge sees, live.
// Everything here passes through the bridge's MCP server: which sessions are
// connected, the notes sent and what Claude did with them, its questions, every
// permission prompt (allow or deny here), and messages both ways (the developer's
// go to the session as channel messages; Claude answers with its reply tool).
// Claude's own terminal output doesn't pass through MCP, so it isn't shown.

import type { SessionFeed, SessionFeedEntry, SessionFeedEvent, SessionInfo } from '@agentic-ui/core';
import { eventStream } from '@agentic-ui/handler-mcp';
import { agentFromSessions, agentKey, agentName, DEFAULT_AGENT, PAIR_COMMAND, send, SETUP_AGENTS, SETUP_COMMAND, type PairedBridge } from './shared.js';
import { clear, h } from './ui.js';

export const CLAUDE_CSS = /* css */ `
.cc-picker { display: flex; align-items: center; gap: 8px; margin: 10px 2px 0; }
.cc-picker label { color: var(--muted); font-size: 12px; font-weight: 500; }
.cc-picker select { flex: 1; min-width: 0; min-height: 30px; padding: 4px 8px; }
.cc-head { margin: 12px 0 0; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; display: grid; gap: 6px; }
.cc-project { font-weight: 600; display: flex; align-items: center; gap: 8px; min-width: 0; }
.cc-host { font: 500 11.5px var(--mono); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-session { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; min-width: 0; }
.cc-session span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--faint); }
.dot.on { background: var(--ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 20%, transparent); }
.cc-hint { color: var(--muted); font-size: 12px; line-height: 1.5; }
.cc-hint code { font-size: 11px; overflow-wrap: anywhere; }
.cc-feed { list-style: none; margin: 12px 0 0; padding: 0; display: grid; gap: 10px; }
.cc-sys { text-align: center; color: var(--faint); font-size: 11.5px; }
.cc-item { display: grid; gap: 4px; }
.cc-item time, .cc-sys time { color: var(--faint); font-size: 11px; }
.cc-who { font-size: 11.5px; font-weight: 600; color: var(--muted); display: flex; gap: 8px; align-items: baseline; }
.cc-bubble { padding: 8px 11px; border-radius: 12px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; max-width: 92%; }
.cc-item.claude .cc-bubble { background: var(--raised); justify-self: start; border-top-left-radius: 4px; }
.cc-item.developer { justify-items: end; }
.cc-item.developer .cc-bubble { background: var(--accent); color: var(--accent-fg); border-top-right-radius: 4px; }
.cc-event { padding: 8px 11px; border-left: 3px solid var(--line-strong); color: var(--fg); line-height: 1.45; overflow-wrap: anywhere; }
.cc-event.resolved { border-color: var(--ok); } .cc-event.acknowledged { border-color: var(--pending); } .cc-event.dismissed { border-color: var(--faint); }
.cc-event .quote { color: var(--muted); font-size: 12px; display: block; margin-top: 2px; }
.cc-card { padding: 10px 12px; border: 1px solid var(--line-strong); border-radius: 10px; display: grid; gap: 8px; line-height: 1.45; overflow-wrap: anywhere; }
.cc-card.open { border-color: var(--pending); background: color-mix(in srgb, var(--pending) 8%, transparent); }
.cc-card pre { margin: 0; padding: 7px 9px; border-radius: 7px; background: var(--raised); font: 11.5px/1.45 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 180px; overflow: auto; }
.cc-card .row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.cc-card .row input { flex: 1; min-width: 120px; }
.cc-outcome { font-size: 12px; font-weight: 600; color: var(--muted); }
.cc-outcome.allow { color: var(--ok); } .cc-outcome.deny { color: var(--danger); }
.cc-compose {
  position: sticky; bottom: 0; margin: 14px -12px -24px; padding: 10px 12px 12px; background: var(--surface);
  border-top: 1px solid var(--line); display: grid; gap: 6px;
}
.cc-compose .row { display: flex; gap: 6px; align-items: flex-end; }
.cc-compose textarea { flex: 1; min-height: 38px; max-height: 160px; resize: vertical; }
.cc-compose select { min-height: 28px; padding: 2px 6px; font-size: 12px; }
.cc-error { color: var(--danger); font-size: 12px; }
.cc-on { color: var(--muted); font-size: 11.5px; }
.cc-wait { color: var(--muted); font-size: 11.5px; font-style: italic; }
`;

const KEY = 'agentic-ui:panel-claude-site';
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const host = (origin: string) => origin.replace(/^https?:\/\//, '');
const quote = (s: string) => `“${s.length > 90 ? `${s.slice(0, 89)}…` : s}”`;
const CHANNEL_COMMAND = 'claude --dangerously-load-development-channels plugin:agentic-ui@agentic-ui';

/** What to do to get the site's agent connected. */
function startHint(name: string): HTMLElement {
  if (name === 'Claude Code') return h('div', { class: 'cc-hint' }, 'Start Claude Code in the project with the plugin as a channel: ', h('code', {}, CHANNEL_COMMAND));
  if (name !== DEFAULT_AGENT) return h('div', { class: 'cc-hint' }, `Start ${name} in the project and ask it to "fix my UI notes". New notes don't reach it on their own: say "keep going" and it watches for more.`);
  return h('div', { class: 'cc-hint' }, 'Start your coding agent in the project. Claude Code: ', h('code', {}, CHANNEL_COMMAND), '. ',
    `${SETUP_AGENTS.map((a) => a.label).join(', ')}: set it up once with `, h('code', {}, `${SETUP_COMMAND} <${SETUP_AGENTS.map((a) => a.arg).join('|')}>`), '.');
}

/** "Codex (codex-mcp-client 0.9) · since 10:42"; sessions from bridges before API 6 only give the client. */
const sessionLabel = (s: SessionInfo) => `${s.agent ? `${s.agent}${s.client ? ` (${s.client})` : ''}` : s.client ?? 'Claude Code'} · since ${time(s.startedAt)}`;

/** The sites paired with a bridge, with their project names. */
async function pairedSites(): Promise<Array<{ origin: string; bridge: PairedBridge }>> {
  const all = await chrome.storage.local.get(null);
  return Object.entries(all)
    .filter(([k]) => k.startsWith('bridge:'))
    .map(([k, v]) => ({ origin: k.slice('bridge:'.length), bridge: v as PairedBridge }))
    .filter(({ bridge }) => typeof bridge?.port === 'number');
}

export interface ClaudeTab {
  /** Draws the tab into `root`, preferring `site` when it is paired. Keeps its state between calls. */
  show(root: HTMLElement, site: string): Promise<void>;
  /** Closes the live stream (the tab is hidden). */
  hide(): void;
}

export function claudeTab(): ClaudeTab {
  let origin = '';
  let feed: SessionFeed | null = null;
  let error = '';
  let unsubscribe: (() => void) | null = null;
  const nodes = new Map<string, HTMLElement>();

  const head = h('div', { class: 'cc-head', 'aria-live': 'polite' });
  const list = h('ol', { class: 'cc-feed', 'aria-label': 'Agent sessions' });
  const errorLine = h('div', { class: 'cc-error', role: 'status' });
  const box = h('textarea', { rows: 2, placeholder: 'Message the agent…', 'aria-label': 'Message to the agent' });
  /** The site's agent as last seen, until the feed says who is connected now. */
  let lastAgent = '';
  /** "Codex" while Codex is connected; the last one seen, or "Coding agent", when none is. */
  const agentNow = () => {
    const name = agentFromSessions(feed?.sessions ?? [], lastAgent);
    if (live().length && name !== lastAgent) {
      lastAgent = name;
      // Sessions arrive over the stream, not through the worker: keep the site's name current for the toolbar and the tab.
      void chrome.storage.local.set({ [agentKey(origin)]: name }).catch(() => {});
    }
    return name;
  };
  const target = h('select', { 'aria-label': 'Send to session' });
  const sendBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => void say() }, 'Send');
  const compose = h('div', { class: 'cc-compose' }, h('div', { class: 'row' }, box, sendBtn), target, errorLine);
  const body = h('div', {}, head, list, compose);
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void say(); }
  });
  box.addEventListener('input', () => { sendBtn.disabled = !box.value.trim(); });

  const call = <T>(action: string, args?: Record<string, unknown>) =>
    send<T>({ type: 'connector-action', connector: 'mcp', action, origin, ...(args ? { args } : {}) });
  const live = () => (feed?.sessions ?? []).filter((s) => s.connected);
  const fail = (err: unknown) => { errorLine.textContent = err instanceof Error ? err.message : String(err); };

  async function say(): Promise<void> {
    const text = box.value.trim();
    if (!text || !feed) return;
    sendBtn.disabled = true;
    errorLine.textContent = '';
    try {
      await call('say', { text, ...(target.value ? { session: target.value } : {}) });
      box.value = '';
      await load();
    } catch (err) {
      fail(err);
    } finally {
      sendBtn.disabled = !box.value.trim();
    }
  }

  async function act(action: string, args: Record<string, unknown>): Promise<void> {
    errorLine.textContent = '';
    try {
      const r = await call<{ ok: boolean; message?: string }>(action, args);
      if (r && r.ok === false) fail(r.message ?? 'Failed.');
    } catch (err) {
      fail(err);
    }
    await load();
  }

  function drawHead(): void {
    clear(head);
    const project = feed?.project ?? '';
    const name = agentNow();
    head.append(h('div', { class: 'cc-project' }, project || name, h('span', { class: 'cc-host' }, host(origin))));
    if (error) {
      head.append(h('div', { class: 'cc-session' }, h('i', { class: 'dot' }), h('span', {}, error)));
    } else if (feed) {
      const sessions = live();
      for (const s of sessions) head.append(h('div', { class: 'cc-session', title: s.id }, h('i', { class: 'dot on' }), h('span', {}, `Connected · ${sessionLabel(s)}`)));
      if (!sessions.length) {
        head.append(
          h('div', { class: 'cc-session' }, h('i', { class: 'dot' }), h('span', {}, name === DEFAULT_AGENT ? 'No coding agent connected' : `No ${name} session connected`)),
          startHint(name));
      }
    }
    // Who a message goes to, when more than one session is connected.
    const sessions = live();
    const keep = target.value;
    clear(target);
    for (const s of sessions) target.append(h('option', { value: s.id, selected: s.id === keep }, `To: ${sessionLabel(s)}`));
    target.hidden = sessions.length < 2;
    box.disabled = !feed;
    box.placeholder = sessions.length ? `Message ${name}…` : `Message the next ${name === DEFAULT_AGENT ? 'agent' : name} session…`;
    box.setAttribute('aria-label', `Message to ${name === DEFAULT_AGENT ? 'the agent' : name}`);
    sendBtn.disabled = !box.value.trim() || !feed;
    // "Waiting" lines depend on whether a session is connected.
    for (const e of feed?.entries ?? []) if (e.kind === 'message' && e.delivered === false) put(e);
  }

  /** The agent behind a session, e.g. "Cursor"; bridges before API 6 don't say, and only Claude Code connected then. */
  const agentOf = (session?: string) => (session && feed?.sessions.find((x) => x.id === session)?.agent) || 'Claude Code';
  const who = (session?: string) => { const a = agentOf(session); return a === 'Claude Code' ? 'Claude' : a; };

  function entryNode(e: SessionFeedEntry): HTMLElement {
    const at = h('time', { datetime: e.at }, time(e.at));
    switch (e.kind) {
      case 'session':
        return h('li', { class: 'cc-sys' }, `${agentOf(e.session)} ${e.state}${e.client ? ` (${e.client})` : ''} · `, at);
      case 'message':
        return h('li', { class: `cc-item ${e.from}` },
          h('div', { class: 'cc-who' }, e.from === 'claude' ? who(e.session) : e.note ? 'Your follow-up' : 'You', at),
          e.note ? h('span', { class: 'quote cc-on' }, `On ${quote(e.comment ?? '')}`) : '',
          h('div', { class: 'cc-bubble' }, e.text),
          e.delivered === false
            ? h('div', { class: 'cc-wait' }, live().length ? `Waiting for ${agentNow() === DEFAULT_AGENT ? 'the agent' : agentNow()} to pick it up…` : `Waiting for ${agentNow() === DEFAULT_AGENT ? 'an agent' : `a ${agentNow()}`} session. It goes to the next one that starts.`)
            : '');
      case 'notes':
        return h('li', { class: 'cc-item' }, h('div', { class: 'cc-who' }, `You sent ${e.notes.length} note${e.notes.length === 1 ? '' : 's'}`, at),
          h('div', { class: 'cc-event' }, ...e.notes.map((n) => h('span', { class: 'quote' }, quote(n.comment)))));
      case 'status': {
        const verb = { acknowledged: 'is working on', resolved: 'fixed', dismissed: 'dismissed', pending: 'got', draft: 'got' }[e.status];
        return h('li', { class: 'cc-item' }, h('div', { class: 'cc-who' }, who(e.session), at),
          h('div', { class: `cc-event ${e.status}` }, `${verb[0]!.toUpperCase()}${verb.slice(1)} `, h('span', {}, quote(e.comment)),
            e.reply ? h('span', { class: 'quote' }, e.reply) : null));
      }
      case 'question': {
        const card = h('div', { class: `cc-card${e.open ? ' open' : ''}` },
          h('div', {}, h('strong', {}, `${who(e.session)} asks: `), e.text),
          h('span', { class: 'quote' }, `About ${quote(e.comment)}`));
        if (e.open) {
          const input = h('input', { type: 'text', placeholder: 'Your answer', 'aria-label': 'Your answer' });
          const answer = (text: string) => { if (text.trim()) void act('answer', { id: e.note, askId: e.askId, text: text.trim() }); };
          input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') answer(input.value); });
          card.append(
            e.options?.length ? h('div', { class: 'row' }, ...e.options.map((o) => h('button', { class: 'btn sm', type: 'button', onclick: () => answer(o) }, o))) : '',
            h('div', { class: 'row' }, input, h('button', { class: 'btn sm primary', type: 'button', onclick: () => answer(input.value) }, 'Answer')));
        } else {
          card.append(h('div', { class: 'cc-outcome' }, e.answer !== undefined ? `You answered: ${e.answer}` : 'No longer waiting'));
        }
        return h('li', { class: 'cc-item' }, h('div', { class: 'cc-who' }, who(e.session), at), card);
      }
      case 'permission': {
        const card = h('div', { class: `cc-card${e.open ? ' open' : ''}` },
          h('div', {}, e.text),
          e.detail ? h('pre', {}, e.detail) : '',
          e.note ? h('span', { class: 'quote' }, 'While working on a note') : '');
        if (e.open) {
          card.append(h('div', { class: 'row' },
            h('button', { class: 'btn sm primary', type: 'button', onclick: () => void act('permission', { requestId: e.requestId, behavior: 'allow' }) }, 'Allow'),
            h('button', { class: 'btn sm', type: 'button', onclick: () => void act('permission', { requestId: e.requestId, behavior: 'deny' }) }, 'Deny')));
        } else {
          const label = { allow: 'Allowed', deny: 'Denied', elsewhere: 'Answered in the terminal' }[e.outcome ?? 'elsewhere'];
          card.append(h('div', { class: `cc-outcome ${e.outcome ?? ''}` }, label));
        }
        return h('li', { class: 'cc-item' }, h('div', { class: 'cc-who' }, `Permission · ${e.tool}`, at), card);
      }
    }
  }

  /** Adds or replaces one entry, keeping the view at the bottom if it was there. */
  function put(e: SessionFeedEntry): void {
    const atBottom = innerHeight + scrollY >= document.documentElement.scrollHeight - 40;
    const node = entryNode(e);
    node.dataset.entry = e.id;
    node.dataset.kind = e.kind;
    const old = nodes.get(e.id);
    // Don't redraw an open card under the user's cursor (a typed answer would be lost).
    if (old?.contains(document.activeElement) && 'open' in e && e.open) return;
    if (old) old.replaceWith(node); else list.append(node);
    nodes.set(e.id, node);
    if (feed) {
      const i = feed.entries.findIndex((x) => x.id === e.id);
      if (i >= 0) feed.entries[i] = e; else feed.entries.push(e);
    }
    if (atBottom && !old) scrollTo(0, document.documentElement.scrollHeight);
  }

  async function load(): Promise<void> {
    if (!origin) return;
    const from = origin;
    try {
      const next = await call<SessionFeed>('feed');
      if (from !== origin) return;
      feed = next;
      error = '';
      const ids = new Set(next.entries.map((e) => e.id));
      for (const [id, node] of nodes) if (!ids.has(id)) { node.remove(); nodes.delete(id); }
      for (const e of next.entries) put(e);
    } catch (err) {
      if (from !== origin) return;
      error = err instanceof Error ? err.message : String(err);
    }
    drawHead();
  }

  function connect(next: string): void {
    unsubscribe?.();
    origin = next;
    feed = null;
    lastAgent = '';
    void agentName(next).then((n) => { if (origin === next) { lastAgent = n; drawHead(); } });
    error = '';
    nodes.clear();
    clear(list);
    errorLine.textContent = '';
    drawHead();
    const stream = eventStream<SessionFeedEvent>(() => call<string>('stream-url'), 'feed', () => void load());
    unsubscribe = stream.subscribe((ev) => {
      if (!feed) return;
      if (ev.sessions) { feed.sessions = ev.sessions; drawHead(); }
      if (ev.entry) put(ev.entry);
    });
    void load();
  }

  return {
    async show(root, site) {
      const sites = await pairedSites();
      if (!sites.length) {
        this.hide();
        root.append(h('div', { class: 'empty' },
          h('p', {}, h('strong', {}, 'No coding agent session yet')),
          h('p', {}, 'Pair a localhost site with your coding agent\'s bridge to see its sessions here. In Claude Code, run ',
            h('code', {}, '/agentic-ui:pair'), '; ask Codex, Cursor and other agents to "pair the extension", or run ', h('code', {}, PAIR_COMMAND),
            ' in the project. Then enter the code in Settings, under the site.'),
          h('p', {}, h('button', { class: 'btn sm', type: 'button', onclick: () => void send({ type: 'open-options', section: 'sites' }) }, 'Open settings'))));
        return;
      }
      let remembered = '';
      try { remembered = localStorage.getItem(KEY) ?? ''; } catch { /* fine */ }
      const pick = sites.find((s) => s.origin === site) ?? sites.find((s) => s.origin === origin) ?? sites.find((s) => s.origin === remembered) ?? sites[0]!;
      if (sites.length > 1) {
        const select = h('select', {
          id: 'cc-site',
          onchange: () => { try { localStorage.setItem(KEY, select.value); } catch { /* fine */ } connect(select.value); },
        }, ...sites.map((s) => h('option', { value: s.origin, selected: s.origin === pick.origin }, `${s.bridge.project || 'Project'} · ${host(s.origin)}`)));
        root.append(h('div', { class: 'cc-picker' }, h('label', { for: 'cc-site' }, 'Project'), select));
      }
      root.append(body);
      if (pick.origin !== origin || !unsubscribe) connect(pick.origin);
    },
    hide() {
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}
