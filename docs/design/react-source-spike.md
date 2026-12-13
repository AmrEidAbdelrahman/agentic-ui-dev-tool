# Spike: React source locations (milestone 1)

Nov 7, 2026. The probe script that produced these results (it started each fixture's dev server and probed it in headless Chromium) has since been removed; the mechanism now lives in `packages/adapter-react`.

## Result

Every target resolved to the right component, source line and call site on all three fixtures.

| Fixture | React | Mechanism | Name | Source | Call site | First capture |
| --- | --- | --- | --- | --- | --- | --- |
| Vite + `@vitejs/plugin-react` 6 | 18.3.1 | `fiber._debugSource` | 4/4 | 4/4 | 4/4 | < 1 ms |
| Vite + `@vitejs/plugin-react` 6 | 19.3.1 | `fiber._debugStack` + source maps | 4/4 | 4/4 | 4/4 | ~20 ms |
| Next.js 16.4 App Router (Turbopack) | 19.3.1 | `_debugStack` + source maps, `_debugInfo` for Server Components | 4/4 | 4/4 | 4/4 | ~250 ms |

Later captures take 0–2 ms once source maps are cached.

## How it works

**Definitions.** For a clicked DOM node:
- `source` is where the node's JSX is written: the first app frame of the **host fiber's** creation stack. This is a line inside the nearest component's definition, which is more useful than the definition's first line.
- `callSite` is where the nearest component's element is created: the first app frame of **that component fiber's** creation stack.

**React 18.** `@vitejs/plugin-react` 6 still applies the JSX source transform in dev, so `fiber._debugSource` holds `{ fileName, lineNumber }` (absolute paths). No source maps are needed.

**React 19.** `_debugSource` is gone. Every fiber has `_debugStack`, an `Error` captured when the element was created. Walk its frames:
1. Skip `jsxDEV`/`jsx`/`fakeJSXCallSite`, and stop at `react_stack_bottom_frame` (frames below it are React's render loop).
2. Map each frame through the script's source map (inline `data:` maps in Vite; external index maps with `sections` in Turbopack). Map `sources` are relative to the script URL.
3. The first frame that maps outside `node_modules` is the answer. Decide by the *mapped* location, not the script URL: Turbopack chunk names don't reliably reveal library code.

**Server Components (Next.js).** They have no fibers, but React 19 attaches their info to the client fibers they rendered, in `fiber._debugInfo` entries with `env: 'Server'`, a `name`, and a `debugStack`. Their frames look like `about://React/Server/file:///…/.next/dev/server/chunks/ssr/<chunk>.js?3:41:424`. The chunk's `.map` file sits next to it on disk and maps correctly (for example `app/orders/page.tsx:3`), but **the browser can't read it**. The bridge daemon has to do this step.

**Hierarchy.** Walking up from the clicked node in Next.js yields about 40 framework components (`ErrorBoundary`, `SegmentViewNode`, `InnerLayoutRouter`, and so on). The rule that cleanly removes them with no denylist:
- Keep a client component only if its call site maps to app code.
- Always keep Server Components: routes and layouts are rendered by the framework, so their call site is library code by design.
- Insert Server Components from `_debugInfo` at the fiber they wrap.

Result: `RootLayout (server) > OrdersRoute (server) > ClientFilterPanel > FilterPanel > Button`.

**Names.** Use `type.displayName || type.name`. `forwardRef` needs `type.render`, and `memo` needs `type.type`.

## Decisions

1. **Write our own adapter instead of building on React Grab.** The mechanism is about 150 lines, and the spike already contains it. This closes the open question.
2. **Server Components appear in the hierarchy.** Their source locations come from the bridge (a new `resolve-frames` endpoint). Without the bridge, names still show and `source`/`callSite` stay empty.
3. **Warm the source-map cache when annotate mode turns on.** The first Next.js capture takes about 250 ms, close to the 500 ms adapter budget. After that it takes 0–2 ms.
4. **Paths are made project-relative in one place.** React 18 gives absolute paths, Vite maps give root-relative paths, and Turbopack gives absolute paths. When the bridge supplies the project root, the adapter makes them relative to it. Without the bridge, the adapter cuts absolute paths at the first conventional source folder (`src/`, `app/`, `pages/`, `components/`, `lib/`) as a best effort.

## Not covered yet

- Next.js with `--webpack` instead of Turbopack, React Router/Remix, and Vite's React Compiler.
- Class components and HMR'd modules (`?t=` URLs). Both are expected to work but are untested.
- Large apps: source-map parse time for multi-MB chunks.
- A design system installed from `node_modules`: the rule keeps the library's `Button` (its call site is app code) and drops its internals, which is the intended behavior but is untested.
