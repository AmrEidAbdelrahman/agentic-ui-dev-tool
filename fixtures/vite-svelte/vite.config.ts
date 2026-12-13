import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { agenticSource } from '@agentic-ui/build-plugin/vite';

// `vite build --mode staging` tags elements for the attributes adapter, as a staging build would.
// agenticSource goes first: svelte()'s preprocessor also runs before other plugins.
export default defineConfig(({ mode }) => ({
  plugins: [agenticSource({ enabled: mode === 'staging' }), svelte()],
  build: { outDir: mode === 'staging' ? 'dist-staging' : 'dist' },
}));
