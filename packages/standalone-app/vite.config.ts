import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [tailwindcss(), sveltekit()],
  resolve: {
    // the linked SDK resolves its own @immich/ui copy, so its toasts would ignore the app's toastManager options
    dedupe: ['@immich/ui'],
  },
  server: {
    proxy: {
      '/api': {
        target: process.env.YUCCA_DEV_API_URL ?? 'http://127.0.0.1:22676',
        ws: true,
      },
    },
  },
});
