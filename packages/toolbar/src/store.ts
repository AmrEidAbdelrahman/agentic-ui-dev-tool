import type { Annotation } from '@agentic-ui/core';
import { DEFAULT_SHORTCUT } from './shortcut.js';

export type ToolbarPosition = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
export type ToolbarTheme = 'dark' | 'light' | 'system';

export interface Settings {
  shortcut: string;
  position: ToolbarPosition;
  /** Handler names the developer switched off. Stored as "off" so new handlers start on. */
  disabledHandlers: string[];
  /** Toolbar colour scheme. "system" follows prefers-color-scheme. */
  theme: ToolbarTheme;
  /** Colour of pins, highlights and screenshot outlines, from ANNOTATION_COLORS. '' is the theme's purple. */
  color: string;
}

/** The colours annotations can take. Each keeps white pin numbers readable. */
export const ANNOTATION_COLORS: Array<{ name: string; value: string }> = [
  { name: 'Purple', value: '' },
  { name: 'Red', value: '#e5484d' },
  { name: 'Orange', value: '#dd5f0e' },
  { name: 'Green', value: '#2f9e68' },
  { name: 'Teal', value: '#0e8f9b' },
  { name: 'Blue', value: '#0b7ae3' },
  { name: 'Pink', value: '#d6409f' },
  { name: 'Gray', value: '#6f6e77' },
];

/** The purple used when no colour is chosen, for places outside the toolbar (screenshots). */
export const DEFAULT_ANNOTATION_COLOR = '#6457f9';

export const DEFAULT_SETTINGS: Settings = { shortcut: DEFAULT_SHORTCUT, position: 'bottom-right', disabledHandlers: [], theme: 'dark', color: '' };
const POSITIONS: ToolbarPosition[] = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];
const THEMES: ToolbarTheme[] = ['dark', 'light', 'system'];

/**
 * Where the toolbar keeps annotations and settings. The npm package uses
 * localStorage (sync); the Chrome extension uses chrome.storage (async).
 */
export interface ToolbarStorage {
  get(key: string): unknown | Promise<unknown>;
  set(key: string, value: unknown): void | Promise<void>;
  /** Reports changes made elsewhere (another tab, the extension's side panel). */
  watch?(key: string, cb: (value: unknown) => void): () => void;
}

// localStorage can throw (private mode, blocked storage); the toolbar must keep working without it.
function read(key: string): unknown {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}

function write(key: string, value: unknown): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or blocked: keep the in-memory state
  }
}

export const localStorageBackend: ToolbarStorage = { get: read, set: write };

function isPromise(v: unknown): v is Promise<unknown> {
  return !!v && typeof (v as Promise<unknown>).then === 'function';
}

function isAnnotation(v: unknown): v is Annotation {
  const a = v as Annotation;
  return !!a && a.schemaVersion === 1 && typeof a.id === 'string' && typeof a.comment === 'string' && !!a.target;
}

/** Annotations for one project, persisted in the browser. */
export class AnnotationStore {
  private items: Annotation[];
  private readonly listeners = new Set<() => void>();

  /** Resolves once stored annotations are loaded (immediately for localStorage). */
  readonly ready: Promise<void>;
  private readonly unwatch: (() => void) | undefined;

  constructor(private readonly key: string, private readonly storage: ToolbarStorage = localStorageBackend) {
    const parse = (v: unknown) => (Array.isArray(v) ? v.filter(isAnnotation) : []);
    const stored = storage.get(key);
    if (isPromise(stored)) {
      this.items = [];
      this.ready = stored.then((v) => {
        // Keep anything added before the load finished.
        const loaded = parse(v);
        const ids = new Set(loaded.map((a) => a.id));
        this.items = [...loaded, ...this.items.filter((a) => !ids.has(a.id))];
        this.notify();
      }, () => {});
    } else {
      this.items = parse(stored);
      this.ready = Promise.resolve();
    }
    this.unwatch = storage.watch?.(key, (v) => { this.items = parse(v); this.notify(); });
  }

  dispose(): void {
    this.unwatch?.();
  }

  all(): readonly Annotation[] {
    return this.items;
  }

  get(id: string): Annotation | undefined {
    return this.items.find((a) => a.id === id);
  }

  add(a: Annotation): void {
    this.items = [...this.items, a];
    this.commit();
  }

  update(id: string, patch: Partial<Annotation>): void {
    let changed = false;
    this.items = this.items.map((a) => {
      if (a.id !== id) return a;
      changed = true;
      return { ...a, ...patch };
    });
    if (changed) this.commit();
  }

  remove(ids: string[]): void {
    const drop = new Set(ids);
    this.items = this.items.filter((a) => !drop.has(a.id));
    this.commit();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private commit(): void {
    try {
      const r = this.storage.set(this.key, this.items);
      if (isPromise(r)) r.catch(() => {});
    } catch {
      // keep the in-memory state
    }
    this.notify();
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }
}

/** Saved choices win over team defaults from init(), which win over built-in defaults. */
export function loadSettings(key: string, defaults: Partial<Settings> = {}, saved: unknown = read(key)): Settings {
  return normalizeSettings(defaults, (saved ?? {}) as Partial<Settings>);
}

function normalizeSettings(defaults: Partial<Settings>, saved: Partial<Settings>): Settings {
  const merged = { ...DEFAULT_SETTINGS, ...defaults, ...saved };
  return {
    shortcut: typeof merged.shortcut === 'string' ? merged.shortcut : DEFAULT_SETTINGS.shortcut,
    position: POSITIONS.includes(merged.position) ? merged.position : DEFAULT_SETTINGS.position,
    disabledHandlers: Array.isArray(merged.disabledHandlers) ? merged.disabledHandlers.filter((h) => typeof h === 'string') : [],
    theme: THEMES.includes(merged.theme) ? merged.theme : DEFAULT_SETTINGS.theme,
    color: ANNOTATION_COLORS.some((c) => c.value === merged.color) ? merged.color : '',
  };
}

export function saveSettings(key: string, settings: Settings, storage: ToolbarStorage = localStorageBackend): void {
  try {
    const r = storage.set(key, settings);
    if (isPromise(r)) r.catch(() => {});
  } catch {
    // keep the in-memory settings
  }
}

/** Settings from any storage: sync when it is sync, so the toolbar renders once with them. */
export function readSettings(key: string, defaults: Partial<Settings>, storage: ToolbarStorage): Settings | Promise<Settings> {
  const saved = storage.get(key);
  return isPromise(saved) ? saved.then((v) => loadSettings(key, defaults, v), () => loadSettings(key, defaults, {})) : loadSettings(key, defaults, saved);
}
