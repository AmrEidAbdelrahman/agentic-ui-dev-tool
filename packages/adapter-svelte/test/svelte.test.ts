import { beforeEach, describe, expect, it } from 'vitest';
import { svelte } from '../src/index.js';

const $ = (sel: string) => document.querySelector(sel)!;
const meta = (sel: string, value: unknown) => Object.assign($(sel), { __svelte_meta: value });

beforeEach(() => {
  document.body.innerHTML = '';
  delete (globalThis as { __svelte?: unknown }).__svelte;
});

describe('svelte adapter', () => {
  it('detects only Svelte dev builds', () => {
    document.body.innerHTML = '<div id="a"></div>';
    expect(svelte().detect()).toBe(false);
    meta('#a', { loc: { file: 'src/App.svelte', line: 1, column: 0 } });
    expect(svelte().detect()).toBe(true);
  });

  it('Svelte 4: the element location, named after its file', () => {
    document.body.innerHTML = '<div id="a"><b id="b">x</b></div>';
    meta('#b', { loc: { file: 'src/lib/Card.svelte', line: 4, column: 2, char: 50 } });
    expect(svelte().resolve($('#b'))).toEqual({
      framework: 'svelte',
      name: 'Card',
      hierarchy: ['Card'],
      environment: 'client',
      source: { file: 'src/lib/Card.svelte', line: 4, column: 3 },
    });
  });

  it('skips elements and components from libraries', () => {
    document.body.innerHTML = '<div id="outer"><button id="b">x</button></div>';
    const page = { type: 'component', file: 'src/routes/+layout.svelte', line: 3, column: 0, componentTag: 'Page', parent: null };
    const dialog = { type: 'component', file: 'src/routes/+page.svelte', line: 8, column: 2, componentTag: 'Dialog', parent: page };
    const inner = { type: 'component', file: '/app/node_modules/bits-ui/Dialog.svelte', line: 2, column: 0, componentTag: 'Portal', parent: dialog };
    meta('#outer', { loc: { file: 'src/routes/+page.svelte', line: 9, column: 4 }, parent: dialog });
    meta('#b', { loc: { file: '/app/node_modules/bits-ui/Portal.svelte', line: 1, column: 0 }, parent: inner });
    expect(svelte().resolve($('#b'))).toEqual({
      framework: 'svelte',
      name: 'Dialog',
      hierarchy: ['+layout', 'Page', 'Dialog'],
      environment: 'client',
      source: { file: 'src/routes/+page.svelte', line: 9, column: 5 },
      callSite: { file: 'src/routes/+page.svelte', line: 8, column: 3 },
    });
  });
});
