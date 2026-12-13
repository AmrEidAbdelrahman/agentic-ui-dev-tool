# @agentic-ui/build-plugin

Adds two attributes to every host element (`<div>`, `<button>`, `<my-widget>`) in JSX, Vue and Svelte files at build time:

```html
<button data-source="src/ui/Button.tsx:4:5" data-component="Button" class="btn">Apply</button>
```

The Agentic UI extension reads them, so a note filed on staging names the component and the file and line, not just a selector. Production builds minify component names and drop source info, so without these attributes a staging ticket only has grep anchors.

- `data-source` is the path relative to the project root, then line and column.
- `data-component` is the component the element is written in: the enclosing function in JSX, the file name in `.vue` and `.svelte` files (`Card.vue` → `Card`, `Card/index.svelte` → `Card`). Nested components give the ticket a hierarchy, such as `OrdersPage › FilterPanel › Button`.
- Components (`<Button>`), fragments, member tags (`<motion.div>`), Vue `<slot>` and `<template>`, and Svelte `<svelte:…>` tags are left alone, so no props reach your components.
- `.vue` and `.svelte` files are parsed with the compiler your app already has (`vue/compiler-sfc`, `svelte/compiler`); this package doesn't install either. Templates in another language (`<template lang="pug">`) are skipped.
- Attributes you wrote by hand are kept.
- Server and client builds get the same attributes, so hydration still matches.

The plugin is **off in dev** by default. In dev the extension's React, Vue, Svelte and Angular adapters read components and sources from the framework itself.

## Install

```sh
npm i -D github:AmrEidAbdelrahman/agentic-ui-build#v0.2.0
```

Pin a tag so `npm ci` stays reproducible. pnpm and yarn take the same spec.

## Turn it on for staging only

These attributes put your file paths into the HTML. Gate the plugin to staging builds:

### Vite

```ts
import { agenticSource } from '@agentic-ui/build-plugin/vite';

export default defineConfig({
  plugins: [agenticSource({ enabled: process.env.APP_ENV === 'staging' }), react()],
});
```

Vue, Nuxt and SvelteKit use the same plugin. Put it **before** `vue()` or `svelte()`: it must see the file before the framework compiles it.

```ts
plugins: [agenticSource({ enabled: process.env.APP_ENV === 'staging' }), vue()]      // Vite + Vue
plugins: [agenticSource({ enabled: process.env.APP_ENV === 'staging' }), sveltekit()] // SvelteKit
// nuxt.config.ts
export default defineNuxtConfig({ vite: { plugins: [agenticSource({ enabled: process.env.APP_ENV === 'staging' })] } });
```

### Next.js (Turbopack or webpack)

```js
import { withAgenticSource } from '@agentic-ui/build-plugin/next';

export default withAgenticSource(nextConfig, { enabled: process.env.APP_ENV === 'staging' });
```

Works for `next build` and `next build --webpack`, and with a config written as a function.

### webpack

```js
const { AgenticSourcePlugin } = require('@agentic-ui/build-plugin/webpack');

module.exports = {
  plugins: [new AgenticSourcePlugin({ enabled: process.env.APP_ENV === 'staging' })],
};
```

The loader runs as a `pre` rule, before Babel, SWC or ts-loader. If you prefer to add a rule yourself, use `webpackRule(options)` or point at `@agentic-ui/build-plugin/loader`.

## Options

| Option | Default | |
| --- | --- | --- |
| `enabled` | `true` | `false` turns the plugin off. |
| `dev` | `false` | Also tag elements in dev builds. |
| `root` | Vite root, webpack context, or the cwd | Paths are relative to this. |
| `sourceAttribute` | `'data-source'` | Change it only if you also change the extension's attributes adapter. |
| `componentAttribute` | `'data-component'` | `false` leaves it out. |
| `include` | `/\.(?:m?jsx?\|tsx\|vue\|svelte)$/` | Files to transform. |
| `exclude` | `/[\\/]node_modules[\\/]/` | Files to skip. |

Works with any JSX framework that passes host-element attributes to the DOM, such as React, Preact and Solid, and with Vue 3 and Svelte 4 and 5 templates.

## Angular

Angular isn't covered by this plugin: the Angular CLI compiles templates itself and offers no hook to change them. Instead, give staging a build configuration that keeps Angular's development mode. The extension's Angular adapter then reads component names and their `file:line` from the debug info the CLI emits.

```json
"configurations": {
  "staging": {
    "optimization": { "scripts": false, "styles": true, "fonts": true },
    "sourceMap": false,
    "outputHashing": "all"
  }
}
```

Then `ng build --configuration staging`. Scripts aren't minified, so the bundle is larger than production.
