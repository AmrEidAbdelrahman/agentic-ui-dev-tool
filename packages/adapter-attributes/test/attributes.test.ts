import { beforeEach, describe, expect, it } from 'vitest';
import { AdapterRegistry, captureElement, createAnnotation, pageInfo, toMarkdown, type Adapter } from '@agentic-ui/core';
import { attributes, parseSource } from '../src/index.js';

const $ = (sel: string) => document.querySelector(sel)!;

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('parseSource', () => {
  it.each([
    ['src/ui/Button.tsx:42', { file: 'src/ui/Button.tsx', line: 42 }],
    ['src/ui/Button.tsx:42:7', { file: 'src/ui/Button.tsx', line: 42, column: 7 }],
    ['C:\\proj\\src\\Button.tsx:3', { file: 'C:\\proj\\src\\Button.tsx', line: 3 }],
    ['src/ui/Button.tsx', { file: 'src/ui/Button.tsx' }],
  ])('%s', (input, want) => expect(parseSource(input)).toEqual(want));

  it('ignores empty values', () => expect(parseSource('  ')).toBeUndefined());
});

describe('attributes adapter', () => {
  it('detects only when the attributes are on the page', () => {
    const adapter = attributes();
    expect(adapter.detect()).toBe(false);
    document.body.innerHTML = '<div data-component="App"></div>';
    expect(adapter.detect()).toBe(true);
  });

  it('builds name, hierarchy and source from ancestors', () => {
    document.body.innerHTML = `
      <div data-component="App">
        <section data-component="FilterPanel" data-source="src/features/FilterPanel.tsx:5">
          <button data-component="Button" data-source="src/ui/Button.tsx:8:5"><span id="label">Apply</span></button>
        </section>
      </div>`;
    expect(attributes().resolve($('#label'))).toEqual({
      framework: 'attributes',
      name: 'Button',
      hierarchy: ['App', 'FilterPanel', 'Button'],
      source: { file: 'src/ui/Button.tsx', line: 8, column: 5 },
    });
  });

  it('returns source alone when there are no component attributes', () => {
    document.body.innerHTML = '<p data-source="src/Page.tsx:12"><b id="b">x</b></p>';
    expect(attributes().resolve($('#b'))).toEqual({ framework: 'attributes', source: { file: 'src/Page.tsx', line: 12 } });
  });

  it('returns null outside annotated markup', () => {
    document.body.innerHTML = '<p id="p">plain</p>';
    expect(attributes().resolve($('#p'))).toBeNull();
  });

  it('collapses repeated names and crosses shadow roots', () => {
    document.body.innerHTML = '<div data-component="Page"><my-card id="host" data-component="Card"></my-card></div>';
    const shadow = $('#host').attachShadow({ mode: 'open' });
    shadow.innerHTML = '<div data-component="Card"><i id="icon"></i></div>';
    expect(attributes().resolve(shadow.querySelector('#icon')!)).toMatchObject({ name: 'Card', hierarchy: ['Page', 'Card'] });
  });

  it('supports custom attribute names', () => {
    document.body.innerHTML = '<div data-cmp="Hero" data-loc="src/Hero.vue:3"><h1 id="h">Hi</h1></div>';
    const adapter = attributes({ componentAttribute: 'data-cmp', sourceAttribute: 'data-loc', framework: 'vue' });
    expect(adapter.resolve($('#h'))).toEqual({ framework: 'vue', name: 'Hero', hierarchy: ['Hero'], source: { file: 'src/Hero.vue', line: 3 } });
  });
});

describe('with core, unchanged', () => {
  // Stands in for adapter-react on React 19 without source info: hierarchy only.
  const reactWithoutSource: Adapter = {
    name: 'react',
    detect: () => true,
    resolve: async () => ({ framework: 'react', name: 'Button', hierarchy: ['App', 'OrdersPage', 'FilterPanel', 'Button'], environment: 'client' }),
  };

  it("merges the attributes adapter's source with React's hierarchy", async () => {
    document.body.innerHTML = '<button data-testid="apply" data-source="src/ui/Button.tsx:8">Apply</button>';
    const registry = new AdapterRegistry([reactWithoutSource, attributes()]);
    const info = await captureElement($('button'), { registry });
    expect(info?.component).toEqual({
      framework: 'react',
      name: 'Button',
      hierarchy: ['App', 'OrdersPage', 'FilterPanel', 'Button'],
      environment: 'client',
      source: { file: 'src/ui/Button.tsx', line: 8 },
    });
  });

  it('works as the only adapter, end to end to markdown', async () => {
    document.body.innerHTML = `
      <section data-component="FilterPanel">
        <button data-component="Button" data-source="src/ui/Button.tsx:8" data-testid="apply">Apply</button>
      </section>`;
    const registry = new AdapterRegistry([attributes()]);
    const el = (await captureElement($('button'), { registry }))!;
    expect(el.anchors.attributes).toBeUndefined(); // data-source is read by the adapter, not copied into anchors
    const md = toMarkdown([createAnnotation({ comment: 'Bigger', page: pageInfo(window, registry), target: { kind: 'element', elements: [el] } })]);
    expect(md).toContain('### 1. Button: "Apply" button');
    expect(md).toContain('Component: FilterPanel > Button');
    expect(md).toContain('Component source: src/ui/Button.tsx:8');
  });
});
