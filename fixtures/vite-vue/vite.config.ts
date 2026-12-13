import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { agenticSource } from '@agentic-ui/build-plugin/vite';

// `vite build --mode staging` tags elements for the attributes adapter, as a staging build would.
export default defineConfig(({ mode }) => ({
  plugins: [agenticSource({ enabled: mode === 'staging' }), vue()],
  build: { outDir: mode === 'staging' ? 'dist-staging' : 'dist' },
}));
