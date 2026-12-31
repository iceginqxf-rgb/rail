import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(__dirname, 'ui'),
  plugins: [
    react(),
    // SDK namespace imports otherwise pull all Zod error dictionaries into the
    // single-line resource. Only Zod's default (en) is used. UI translations are separate.
    {
      name: 'workstream-zod-default-locale',
      load(id) {
        if (id.endsWith('/zod/v4/locales/index.js')) return 'export { default as en } from "./en.js";';
      },
    },
    viteSingleFile(),
  ],
  build: {
    outDir: path.resolve(__dirname, 'dist/ui'),
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 100000000,
    cssCodeSplit: false,
    rollupOptions: {
      input: path.resolve(__dirname, 'ui/index.html'),
    },
  },
  server: {
    port: 5173,
  },
});
