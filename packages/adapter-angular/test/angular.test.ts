import { afterEach, describe, expect, it } from 'vitest';
import { angular, className } from '../src/index.js';

const $ = (sel: string) => document.querySelector(sel)!;
const w = globalThis as { ng?: unknown };

function setup(components: Record<string, { name: string; debugInfo?: Record<string, unknown> }>) {
  const byEl = new Map<Element, unknown>();
  for (const [sel, c] of Object.entries(components)) {
    const ctor = { name: c.name, ɵcmp: { debugInfo: c.debugInfo ?? null } };
    byEl.set($(sel), { constructor: ctor });
  }
  w.ng = { getComponent: (el: Element) => byEl.get(el) ?? null };
}

afterEach(() => {
  delete w.ng;
  document.body.innerHTML = '';
});

describe('className', () => {
  it('strips the underscore esbuild adds to decorated classes', () => expect(className({ name: '_OrdersPage' })).toBe('OrdersPage'));
  it('prefers the debug info name', () => expect(className({ name: 'a', ɵcmp: { debugInfo: { className: 'Card' } } })).toBe('Card'));
});

describe('angular adapter', () => {
  it('needs the dev-mode debug API and a bootstrapped app', () => {
    document.body.innerHTML = '<app-root ng-version="22.2.6"></app-root>';
    expect(angular().detect()).toBe(false);
    setup({});
    expect(angular().detect()).toBe(true);
  });

  it('walks host elements, skips library components, reads debug info', () => {
    document.body.innerHTML = '<app-root ng-version="22"><orders-page><mat-card><span id="s">x</span></mat-card></orders-page></app-root>';
    setup({
      'app-root': { name: '_AppComponent', debugInfo: { className: 'AppComponent', filePath: 'src/app/app.component.ts', lineNumber: 10 } },
      'orders-page': { name: '_OrdersPage', debugInfo: { className: 'OrdersPage', filePath: 'src/app/orders/orders-page.ts', lineNumber: 22 } },
      'mat-card': { name: 'MatCard', debugInfo: { className: 'MatCard', filePath: 'node_modules/@angular/material/card/card.ts', lineNumber: 5 } },
    });
    expect(angular().resolve($('#s'))).toEqual({
      framework: 'angular',
      name: 'OrdersPage',
      hierarchy: ['AppComponent', 'OrdersPage'],
      environment: 'client',
      source: { file: 'src/app/orders/orders-page.ts', line: 22 },
    });
  });
});
