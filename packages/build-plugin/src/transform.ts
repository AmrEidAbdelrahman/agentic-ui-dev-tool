import { parse, type ParserPlugin } from '@babel/parser';
import MagicString from 'magic-string';
import { isAbsolute, relative, sep } from 'node:path';
import { componentFromFile, svelteTags, tagTemplate, vueTags } from './templates.js';

export interface SourceAttributeOptions {
  /** Turn the plugin off without removing it, e.g. `enabled: process.env.APP_ENV === 'staging'`. Default `true`. */
  enabled?: boolean;
  /**
   * Also tag elements in dev builds. Default `false`: in dev the React adapter
   * already reads sources and call sites, which beats what attributes can carry.
   */
  dev?: boolean;
  /** Paths in `data-source` are relative to this directory. Default `process.cwd()`. */
  root?: string;
  /** Attribute holding `file:line:column`. Default `data-source`. */
  sourceAttribute?: string;
  /** Attribute naming the enclosing component, or `false` to leave it out. Default `data-component`. */
  componentAttribute?: string | false;
  /** Files to transform. Default `.js`, `.jsx`, `.mjs`, `.tsx`, `.vue` and `.svelte`. */
  include?: RegExp;
  /** Files to skip. Default anything under `node_modules`. */
  exclude?: RegExp;
}

export interface TransformResult {
  code: string;
  map: ReturnType<MagicString['generateMap']>;
}

export const DEFAULT_INCLUDE = /\.(?:m?jsx?|tsx|vue|svelte)$/;
export const DEFAULT_EXCLUDE = /[\\/]node_modules[\\/]/;

/** Strips a bundler query (`?v=123`) or hash from a module id. */
export function cleanId(id: string): string {
  return id.replace(/[?#].*$/, '');
}

export function shouldTransform(id: string, options: SourceAttributeOptions = {}): boolean {
  if (id.startsWith('\0')) return false;
  // Vite's per-block requests for an SFC (`App.vue?vue&type=style&index=0.css`) carry CSS or JS, not the file.
  if (/\.(?:vue|svelte)\?/.test(id) && /[?&](?:vue|svelte|type=)/.test(id)) return false;
  const file = cleanId(id);
  return (options.include ?? DEFAULT_INCLUDE).test(file) && !(options.exclude ?? DEFAULT_EXCLUDE).test(file);
}

function parserPlugins(file: string): ParserPlugin[] {
  if (/\.tsx$/.test(file)) return ['jsx', 'typescript'];
  if (/\.[cm]?ts$/.test(file)) return ['typescript'];
  return ['jsx'];
}

/** The path written into `data-source`: relative to root, with forward slashes. */
export function displayPath(file: string, root: string): string {
  const rel = isAbsolute(file) ? relative(root, file) : file;
  return rel.split(sep).join('/');
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

type Node = { type: string; start?: number | null; end?: number | null; [key: string]: unknown };

const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';

const isComponentName = (name: unknown): name is string => typeof name === 'string' && /^[A-Z]/.test(name);

/** `div`, `my-widget`: a host element, which renders to the DOM as itself. `Button`, `motion.div`: not. */
function hostTagName(opening: Node): string | undefined {
  const name = opening.name as Node;
  if (name.type !== 'JSXIdentifier') return undefined;
  const tag = name.name as string;
  return /^[a-z]/.test(tag) ? tag : undefined;
}

function hasAttribute(opening: Node, attr: string): boolean {
  return (opening.attributes as Node[]).some(
    (a) => a.type === 'JSXAttribute' && (a.name as Node).type === 'JSXIdentifier' && (a.name as Node).name === attr,
  );
}

const SKIP_KEYS = new Set(['loc', 'start', 'end', 'extra', 'comments', 'leadingComments', 'trailingComments', 'innerComments', 'range']);

/**
 * Adds `data-source="src/ui/Button.tsx:8:5"` to every JSX host element, and
 * `data-component="Button"` naming the component function it sits in.
 * Returns `null` when nothing changed or the file doesn't parse.
 */
export function transformSource(code: string, id: string, options: SourceAttributeOptions = {}): TransformResult | null {
  if (!code.includes('<')) return null;
  const file = cleanId(id);
  if (/\.(?:vue|svelte)$/.test(file)) return transformTemplate(code, file, options);
  const plugins = parserPlugins(file);
  if (!plugins.includes('jsx')) return null;

  let ast: Node;
  try {
    ast = parse(code, { sourceType: 'module', plugins, errorRecovery: true }) as unknown as Node;
  } catch {
    return null; // Not ours to report; the real compiler will.
  }

  const sourceAttr = options.sourceAttribute ?? 'data-source';
  const componentAttr = options.componentAttribute === undefined ? 'data-component' : options.componentAttribute;
  const path = escapeAttr(displayPath(file, options.root ?? process.cwd()));
  const s = new MagicString(code);
  let changed = false;

  // `hint` is the name a function would get from where it sits: `const Card = memo(() => ...)`.
  const visit = (node: Node, component: string | undefined, hint: string | undefined): void => {
    let inner = component;
    switch (node.type) {
      case 'FunctionDeclaration':
      case 'ClassDeclaration':
      case 'FunctionExpression':
      case 'ClassExpression':
      case 'ArrowFunctionExpression': {
        const own = (node.id as Node | null | undefined)?.name ?? hint;
        if (isComponentName(own)) inner = own;
        break;
      }
      case 'JSXOpeningElement': {
        const tag = hostTagName(node);
        if (tag && typeof node.end === 'number') {
          const nameEnd = (node.name as Node).end as number;
          const loc = (node as { loc?: { start: { line: number; column: number } } }).loc;
          let insert = '';
          if (loc && !hasAttribute(node, sourceAttr)) insert += ` ${sourceAttr}="${path}:${loc.start.line}:${loc.start.column + 1}"`;
          if (componentAttr && component && !hasAttribute(node, componentAttr)) insert += ` ${componentAttr}="${component}"`;
          if (insert) {
            s.appendLeft(nameEnd, insert);
            changed = true;
          }
        }
        break;
      }
    }

    for (const key of Object.keys(node)) {
      if (SKIP_KEYS.has(key)) continue;
      const value = node[key];
      let childHint: string | undefined;
      if (node.type === 'VariableDeclarator' && key === 'init') childHint = ((node.id as Node).name as string | undefined);
      else if (node.type === 'CallExpression' && key === 'arguments') childHint = hint; // memo(forwardRef(...))
      else if (node.type === 'AssignmentExpression' && key === 'right') childHint = (node.left as Node).name as string | undefined;
      else if ((node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression') && key === 'expression') childHint = hint;
      if (Array.isArray(value)) {
        for (const child of value) if (isNode(child)) visit(child, inner, childHint);
      } else if (isNode(value)) {
        visit(value, inner, childHint);
      }
    }
  };

  visit(ast, undefined, undefined);
  if (!changed) return null;
  return { code: s.toString(), map: s.generateMap({ source: file, includeContent: true, hires: 'boundary' }) };
}

/**
 * Vue and Svelte: tags each plain element in the template, naming the component after
 * the file. Uses the app's own compiler to parse; returns `null` when it isn't installed
 * or the file doesn't parse, and the framework's compiler reports the error.
 */
function transformTemplate(code: string, file: string, options: SourceAttributeOptions): TransformResult | null {
  const root = options.root ?? process.cwd();
  const tags = file.endsWith('.vue') ? vueTags(code, file, root) : svelteTags(code, root);
  if (!tags) return null;
  const componentAttr = options.componentAttribute === undefined ? 'data-component' : options.componentAttribute;
  const s = tagTemplate(code, tags, {
    path: escapeAttr(displayPath(file, root)),
    component: componentFromFile(file),
    sourceAttr: options.sourceAttribute ?? 'data-source',
    componentAttr,
  });
  if (!s) return null;
  return { code: s.toString(), map: s.generateMap({ source: file, includeContent: true, hires: 'boundary' }) };
}
