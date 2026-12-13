// Ticket fields and Improve: where the settings live and what each model tier says about
// where the note goes. Loaded by every page, so it holds no network code.
//
// chrome.storage.sync   agentic-ui:improve   ImproveConfig (team rules, the model choice; part of team presets)
// chrome.storage.local  secret:improve       { apiKey } for the chosen provider (never synced or exported)

import { normalizeRules, type TeamRules } from '@agentic-ui/core';

export const IMPROVE_KEY = 'agentic-ui:improve';
export const IMPROVE_SECRET_KEY = 'secret:improve';

/**
 * Which model drafts tickets. 'auto' picks the best that works: the user's own key when
 * one is saved, else Chrome's built-in model when this computer has it, else no model (the form).
 */
export type ProviderChoice = 'auto' | 'chrome' | 'anthropic' | 'openai' | 'gemini' | 'ollama' | 'agent' | 'none';

/**
 * The coding agent through the agentic-ui bridge: Claude Code, Codex, Cursor… drafts the
 * ticket in its own session, so a tester needs no API key. Its pairing is stored like a
 * site's (`bridge:<origin>`) under this name, as testers' sites aren't on localhost.
 */
export const IMPROVE_BRIDGE = 'improve';
export type KeyProvider = 'anthropic' | 'openai' | 'gemini' | 'ollama';

export interface ImproveConfig {
  rules: TeamRules;
  /** Default 'auto'. */
  provider: ProviderChoice;
  /** The provider an API key is saved for (auto uses it). */
  keyProvider?: KeyProvider;
  /** Model name for the key provider; empty for its default. */
  model?: string;
  /** Ollama's address. Default http://localhost:11434. */
  ollamaUrl?: string;
  /** The ticket fields form on notes. Default true. */
  form?: boolean;
}

export const PROVIDERS: Record<KeyProvider, { label: string; defaultModel: string; keyHelp: string; needsKey: boolean }> = {
  anthropic: { label: 'Anthropic', defaultModel: 'claude-opus-5-5', keyHelp: 'An API key from console.anthropic.com.', needsKey: true },
  openai: { label: 'OpenAI', defaultModel: 'gpt-5-mini', keyHelp: 'An API key from platform.openai.com.', needsKey: true },
  gemini: { label: 'Google Gemini', defaultModel: 'gemini-2.5-flash', keyHelp: 'An API key from aistudio.google.com.', needsKey: true },
  ollama: { label: 'Ollama (local)', defaultModel: 'llama3.2-vision', keyHelp: 'No key. Start Ollama with OLLAMA_ORIGINS=chrome-extension://* so the extension can reach it.', needsKey: false },
};

export const DEFAULT_OLLAMA = 'http://localhost:11434';

export function normalizeImprove(v: unknown): ImproveConfig {
  const c = (v && typeof v === 'object' ? v : {}) as Partial<ImproveConfig>;
  const choices: ProviderChoice[] = ['auto', 'chrome', 'anthropic', 'openai', 'gemini', 'ollama', 'agent', 'none'];
  return {
    rules: normalizeRules(c.rules),
    provider: choices.includes(c.provider as ProviderChoice) ? c.provider! : 'auto',
    ...(c.keyProvider && c.keyProvider in PROVIDERS ? { keyProvider: c.keyProvider } : {}),
    ...(typeof c.model === 'string' && c.model.trim() ? { model: c.model.trim() } : {}),
    ...(typeof c.ollamaUrl === 'string' && c.ollamaUrl.trim() ? { ollamaUrl: c.ollamaUrl.trim().replace(/\/+$/, '') } : {}),
    form: c.form !== false,
  };
}

/** Hosts a key provider calls; Chrome is asked for access when the key is saved. */
export function providerHosts(p: KeyProvider, ollamaUrl?: string): string[] {
  switch (p) {
    case 'anthropic': return ['https://api.anthropic.com/*'];
    case 'openai': return ['https://api.openai.com/*'];
    case 'gemini': return ['https://generativelanguage.googleapis.com/*'];
    case 'ollama': {
      try { const u = new URL(ollamaUrl || DEFAULT_OLLAMA); return [`${u.protocol}//${u.hostname}/*`]; } catch { return []; }
    }
  }
}

/** The model that would run now, as the toolbar and the settings page describe it. */
export interface ResolvedModel {
  kind: 'chrome' | 'agent' | KeyProvider;
  label: string;
  /** Where the note goes, e.g. "On-device: nothing leaves your computer". */
  privacy: string;
}

/** `model` is the agent's name for 'agent', e.g. "Claude Code". */
export function describeModel(kind: 'chrome' | 'agent' | KeyProvider, model: string | undefined, screenshots: boolean): ResolvedModel {
  const what = screenshots ? 'the note and screenshot' : 'the note';
  if (kind === 'chrome') return { kind, label: 'Chrome\'s built-in AI', privacy: 'On-device: nothing leaves your computer.' };
  if (kind === 'agent') {
    const name = model && model !== 'Coding agent' ? model : 'your coding agent';
    return { kind, label: model || 'Coding agent', privacy: `Sends ${what} to ${name} on this computer, which drafts it in its session.` };
  }
  const p = PROVIDERS[kind];
  const name = model || p.defaultModel;
  if (kind === 'ollama') return { kind, label: `Ollama ${name}`, privacy: `Sends ${what} to Ollama on this computer.` };
  return { kind, label: `${p.label} ${name}`, privacy: `Sends ${what} to ${p.label}.` };
}
