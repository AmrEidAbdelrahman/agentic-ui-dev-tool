// The agent's questions and permission requests as Chrome notifications, for when the
// user isn't looking at the page the note is on: another tab, another app, or the
// window in the background. When the note's site is in front, the toolbar pops the
// question up on the page itself, so no notification is shown.

import type { Annotation } from '@agentic-ui/core';
import { agentName, annotationsKey, ANNOTATIONS_KEY, DEFAULT_AGENT } from './shared.js';

declare const __FIREFOX__: boolean;

type Ask = NonNullable<Annotation['ask']>;
export interface AskRef { origin: string; note: string; ask: string }

const PREFIX = 'ask|';

export const notificationId = (r: AskRef) => PREFIX + [r.origin, r.note, r.ask].map(encodeURIComponent).join('|');

export function parseNotificationId(id: string): AskRef | null {
  if (!id.startsWith(PREFIX)) return null;
  const parts = id.slice(PREFIX.length).split('|').map((p) => { try { return decodeURIComponent(p); } catch { return ''; } });
  const [origin, note, ask] = parts;
  return parts.length === 3 && origin && note && ask ? { origin, note, ask } : null;
}

const asks = (list: unknown) => new Map((Array.isArray(list) ? (list as Annotation[]) : [])
  .filter((a) => a?.ask?.id)
  .map((a) => [`${a.id}|${a.ask!.id}`, a] as const));

/** The questions that appeared and the ones that went away (answered anywhere, or withdrawn) in one change of a site's notes. */
export function askChanges(origin: string, oldList: unknown, newList: unknown): { added: Annotation[]; gone: AskRef[] } {
  const before = asks(oldList), after = asks(newList);
  return {
    added: [...after].filter(([k]) => !before.has(k)).map(([, a]) => a),
    gone: [...before].filter(([k]) => !after.has(k)).map(([, a]) => ({ origin, note: a.id, ask: a.ask!.id })),
  };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** What the notification says; a permission request gets Allow and Deny buttons. */
export function askNotification(a: Annotation, ask: Ask, agent: string): chrome.notifications.NotificationCreateOptions {
  const who = agent === DEFAULT_AGENT ? 'Your coding agent' : agent;
  const permission = ask.kind === 'permission';
  return {
    type: 'basic',
    iconUrl: 'icons/128.png',
    title: permission ? `${who} needs your OK` : `${who} asks`,
    message: clip(ask.text, 300),
    contextMessage: clip(`On your note: ${a.comment}`, 120),
    priority: 2,
    requireInteraction: true,
    // Firefox has no notification buttons (and rejects them): a click opens the note, where the pin asks.
    ...(permission && !__FIREFOX__ ? { buttons: [{ title: 'Allow' }, { title: 'Deny' }] } : {}),
  };
}

export interface AskNotifierDeps {
  /** Answers a permission request through the coding agent connector. */
  answer(ref: AskRef, behavior: 'allow' | 'deny'): Promise<void>;
  /** Whether the toolbar is running in the given tab. */
  toolbarIn(tabId: number): Promise<boolean>;
}

const originOf = (url: string | undefined) => { try { return url ? new URL(url).origin : null; } catch { return null; } };

/** Whether the note's site is in front with the toolbar on it: then the page shows the question. */
async function seenOnPage(origin: string, deps: AskNotifierDeps): Promise<boolean> {
  const win = await chrome.windows.getLastFocused({ populate: true }).catch(() => null);
  if (!win?.focused) return false;
  const tab = win.tabs?.find((t) => t.active);
  return tab?.id !== undefined && originOf(tab.url) === origin && deps.toolbarIn(tab.id);
}

async function show(origin: string, a: Annotation, deps: AskNotifierDeps): Promise<void> {
  if (await seenOnPage(origin, deps)) return;
  const agent = await agentName(origin).catch(() => DEFAULT_AGENT);
  const id = notificationId({ origin, note: a.id, ask: a.ask!.id });
  await chrome.notifications.create(id, askNotification(a, a.ask!, agent)).catch(() => {});
}

/** Brings the note's page to the front, where the toolbar opens the question on its pin. */
async function openNote(ref: AskRef): Promise<void> {
  const key = annotationsKey(ref.origin);
  const notes = ((await chrome.storage.local.get(key))[key] as Annotation[] | undefined) ?? [];
  const url = notes.find((n) => n.id === ref.note)?.page.url;
  const tabs = (await chrome.tabs.query({})).filter((t) => originOf(t.url) === ref.origin);
  const tab = tabs.find((t) => t.url === url) ?? tabs.find((t) => t.active) ?? tabs[0];
  if (tab?.id !== undefined) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    const created = await chrome.tabs.create({ url: url && originOf(url) === ref.origin ? url : ref.origin });
    if (created.windowId !== undefined) await chrome.windows.update(created.windowId, { focused: true });
  }
}

/** Watches every site's notes for new questions; call once from the service worker's top level. */
export function watchAsks(deps: AskNotifierDeps): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [key, change] of Object.entries(changes)) {
      const origin = ANNOTATIONS_KEY.exec(key)?.[1];
      if (!origin) continue;
      const { added, gone } = askChanges(origin, change.oldValue, change.newValue);
      for (const r of gone) void chrome.notifications.clear(notificationId(r)).catch(() => {});
      for (const a of added) void show(origin, a, deps);
    }
  });
  chrome.notifications.onClicked.addListener((id) => {
    const ref = parseNotificationId(id);
    if (!ref) return;
    void chrome.notifications.clear(id);
    void openNote(ref).catch(() => {});
  });
  // Not in Firefox.
  chrome.notifications.onButtonClicked?.addListener((id, button) => {
    const ref = parseNotificationId(id);
    if (!ref) return;
    void chrome.notifications.clear(id);
    // On failure (answered already, bridge gone) the page is the place to see why.
    deps.answer(ref, button === 0 ? 'allow' : 'deny').catch(() => openNote(ref).catch(() => {}));
  });
}
