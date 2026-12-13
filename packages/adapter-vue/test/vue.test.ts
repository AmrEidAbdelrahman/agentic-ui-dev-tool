import { beforeEach, describe, expect, it } from 'vitest';
import { nameFromFile, vue } from '../src/index.js';

const $ = (sel: string) => document.querySelector(sel)!;
const set = (sel: string, key: string, value: unknown) => Object.assign($(sel), { [key]: value });

beforeEach(() => {
  document.body.innerHTML = '';
  delete (globalThis as { __VUE__?: unknown }).__VUE__;
});

describe('nameFromFile', () => {
  it.each([
    ['/home/me/app/src/ui/Card.vue', 'Card'],
    ['src/ui/DatePicker/index.vue', 'DatePicker'],
  ])('%s', (file, want) => expect(nameFromFile(file)).toBe(want));
});

describe('vue adapter', () => {
  it('detects Vue 3 apps and Vue 2 instances, and nothing else', () => {
    document.body.innerHTML = '<div id="a"></div>';
    expect(vue().detect()).toBe(false);
    set('#a', '__vue__', {});
    expect(vue().detect()).toBe(true);
  });

  it('drops library components and built-ins, PascalCases registered names', () => {
    document.body.innerHTML = '<div id="root"><button id="b">Go</button></div>';
    const app = { type: { __name: 'App', __file: '/home/me/app/src/App.vue' }, parent: null };
    const view = { type: { name: 'RouterView' }, parent: app };
    const page = { type: { name: 'orders-page', __file: '/home/me/app/src/pages/OrdersPage.vue' }, parent: view };
    const lib = { type: { name: 'VBtn', __file: '/home/me/app/node_modules/vuetify/lib/VBtn.vue' }, parent: page };
    const transition = { type: { name: 'BaseTransition' }, parent: lib };
    set('#b', '__vueParentComponent', transition);
    expect(vue().resolve($('#b'))).toEqual({
      framework: 'vue',
      name: 'OrdersPage',
      hierarchy: ['App', 'OrdersPage'],
      environment: 'client',
      source: { file: 'src/pages/OrdersPage.vue' },
      callSite: { file: 'src/App.vue' },
    });
  });

  it('reads Vue 2 instances from the nearest component root', () => {
    document.body.innerHTML = '<div id="root"><div id="card"><span id="s">x</span></div></div>';
    const root: Record<string, unknown> = { $options: {} };
    root.$root = root;
    const card = { $options: { _componentTag: 'order-card', __file: 'src/components/OrderCard.vue' }, $parent: root, $root: root };
    set('#root', '__vue__', root);
    set('#card', '__vue__', card);
    expect(vue().resolve($('#s'))).toEqual({
      framework: 'vue',
      name: 'OrderCard',
      hierarchy: ['Root', 'OrderCard'],
      environment: 'client',
      source: { file: 'src/components/OrderCard.vue' },
    });
  });

  it('returns null outside any component', () => {
    document.body.innerHTML = '<p id="p">x</p>';
    expect(vue().resolve($('#p'))).toBeNull();
  });
});
