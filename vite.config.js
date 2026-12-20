import { defineConfig } from 'vite';

export default defineConfig({
  optimizeDeps: {
    exclude: ['texture-codec'],
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
  },
});
