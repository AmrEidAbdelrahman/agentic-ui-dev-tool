import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Annotation } from '@agentic-ui/core';
import { formatShortcut, matchesShortcut, parseShortcut, shortcutFromEvent } from '../src/shortcut.js';
import { AnnotationStore, DEFAULT_SETTINGS, loadSettings, saveSettings } from '../src/store.js';

const key = (code: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}) => ({
  code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods,
});

describe('shortcuts', () => {
  it('matches exact modifiers by key code', () => {
    expect(matchesShortcut(key('KeyA', { altKey: true, shiftKey: true }), 'Alt+Shift+KeyA')).toBe(true);
    expect(matchesShortcut(key('KeyA', { altKey: true }), 'Alt+Shift+KeyA')).toBe(false);
    expect(matchesShortcut(key('KeyA', { altKey: true, shiftKey: true, metaKey: true }), 'Alt+Shift+KeyA')).toBe(false);
  });

  it('records shortcuts that need a modifier other than Shift', () => {
    expect(shortcutFromEvent(key('KeyK', { metaKey: true, shiftKey: true }))).toBe('Shift+Meta+KeyK');
    expect(shortcutFromEvent(key('KeyK'))).toBeNull();
    expect(shortcutFromEvent(key('KeyK', { shiftKey: true }))).toBeNull();
    expect(shortcutFromEvent(key('AltLeft', { altKey: true }))).toBeNull();
  });

  it('formats for macOS and other platforms', () => {
    expect(formatShortcut('Alt+Shift+KeyA', true)).toBe('⌥⇧A');
    expect(formatShortcut('Ctrl+Digit1', false)).toBe('Ctrl+1');
    expect(parseShortcut('Hyper+KeyA')).toBeNull();
  });
});

const annotation = (id: string, comment = 'c'): Annotation => ({
  schemaVersion: 1, id, createdAt: '2026-11-07T00:00:00Z', comment, status: 'draft',
  page: { url: 'http://localhost/', title: '', viewport: { width: 1, height: 1, dpr: 1 }, colorScheme: 'light' },
  target: { kind: 'element', elements: [] },
});

describe('AnnotationStore', () => {
  beforeEach(() => localStorage.clear());

  it('persists per key and notifies subscribers', () => {
    const store = new AnnotationStore('p1');
    const fn = vi.fn();
    store.subscribe(fn);
    store.add(annotation('a'));
    store.update('a', { status: 'pending', sentTo: ['mcp'] });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(new AnnotationStore('p1').get('a')).toMatchObject({ status: 'pending', sentTo: ['mcp'] });
    expect(new AnnotationStore('p2').all()).toEqual([]);
    store.remove(['a']);
    expect(new AnnotationStore('p1').all()).toEqual([]);
  });

  it('drops corrupt or foreign entries', () => {
    localStorage.setItem('p', JSON.stringify([annotation('ok'), { id: 'x' }, null, 'nope']));
    expect(new AnnotationStore('p').all().map((a) => a.id)).toEqual(['ok']);
    localStorage.setItem('q', '{not json');
    expect(new AnnotationStore('q').all()).toEqual([]);
  });

  it('keeps working when storage throws', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const store = new AnnotationStore('p');
    store.add(annotation('a'));
    expect(store.all()).toHaveLength(1);
    spy.mockRestore();
  });
});

describe('settings', () => {
  beforeEach(() => localStorage.clear());

  it('layers saved settings over team defaults over built-ins', () => {
    expect(loadSettings('s')).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings('s', { position: 'top-left' }).position).toBe('top-left');
    saveSettings('s', { ...DEFAULT_SETTINGS, position: 'bottom-left' });
    expect(loadSettings('s', { position: 'top-left' }).position).toBe('bottom-left');
  });

  it('ignores invalid saved values', () => {
    localStorage.setItem('s', JSON.stringify({ position: 'middle', shortcut: 5, disabledHandlers: [1, 'mcp'], theme: 'neon' }));
    expect(loadSettings('s')).toEqual({ ...DEFAULT_SETTINGS, disabledHandlers: ['mcp'] });
  });

  it('defaults to the dark theme; team defaults and saved choices can change it', () => {
    expect(DEFAULT_SETTINGS.theme).toBe('dark');
    expect(loadSettings('s', { theme: 'system' }).theme).toBe('system');
    saveSettings('s', { ...DEFAULT_SETTINGS, theme: 'light' });
    expect(loadSettings('s', { theme: 'system' }).theme).toBe('light');
  });
});
