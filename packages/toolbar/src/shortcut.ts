// Shortcuts are stored as "Alt+Shift+KeyA": modifiers, then KeyboardEvent.code.
// Using `code` keeps them layout-independent (Option+A types "å" on macOS).

const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const;
type Modifier = (typeof MODIFIERS)[number];

export const DEFAULT_SHORTCUT = 'Alt+Shift+KeyA';

interface ParsedShortcut { mods: Set<Modifier>; code: string }

export function parseShortcut(s: string): ParsedShortcut | null {
  const parts = s.split('+').filter(Boolean);
  const code = parts.pop();
  if (!code) return null;
  const mods = new Set<Modifier>();
  for (const p of parts) {
    if (!(MODIFIERS as readonly string[]).includes(p)) return null;
    mods.add(p as Modifier);
  }
  return { mods, code };
}

interface KeyLike { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }

export function matchesShortcut(e: KeyLike, shortcut: string): boolean {
  const p = parseShortcut(shortcut);
  if (!p || e.code !== p.code) return false;
  return (
    e.ctrlKey === p.mods.has('Ctrl') && e.altKey === p.mods.has('Alt') &&
    e.shiftKey === p.mods.has('Shift') && e.metaKey === p.mods.has('Meta')
  );
}

/** Builds a shortcut from a key press, or null for a bare modifier or an unmodified key. */
export function shortcutFromEvent(e: KeyLike): string | null {
  if (/^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/.test(e.code)) return null;
  const mods: Modifier[] = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Meta');
  if (mods.length === 0 || (mods.length === 1 && mods[0] === 'Shift')) return null; // would block typing
  return [...mods, e.code].join('+');
}

export function formatShortcut(s: string, mac = isMac()): string {
  const p = parseShortcut(s);
  if (!p) return s;
  const key = p.code.replace(/^Key/, '').replace(/^Digit/, '');
  if (mac) {
    const sym: Record<Modifier, string> = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' };
    return MODIFIERS.filter((m) => p.mods.has(m)).map((m) => sym[m]).join('') + key;
  }
  return [...MODIFIERS.filter((m) => p.mods.has(m)), key].join('+');
}

function isMac(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}
