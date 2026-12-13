type Child = Node | string | number | null | undefined | false;
type Props = Record<string, unknown>;

const PROPERTIES = new Set(['value', 'checked', 'disabled', 'selected', 'textContent']);

/** Tiny element factory: h('button', { class: 'x', onclick: fn }, 'Label'). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2), v as EventListener);
    } else if (PROPERTIES.has(k)) {
      (el as unknown as Record<string, unknown>)[k] = v;
    } else {
      el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'number' ? String(c) : c);
  }
  return el;
}

export function clear(el: Element): void {
  while (el.firstChild) el.firstChild.remove();
}

/**
 * Positions an overlay element. Uses the `translate` property, not `transform`: browsers
 * apply `scale` (pin hover, popover entrance) after `transform`, which would scale the
 * position too and fling the element away from where it belongs. `translate` comes after.
 */
export function place(el: HTMLElement, x: number, y: number, w?: number, hgt?: number): void {
  el.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
  if (w !== undefined) el.style.width = `${Math.max(0, Math.round(w))}px`;
  if (hgt !== undefined) el.style.height = `${Math.max(0, Math.round(hgt))}px`;
}
