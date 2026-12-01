import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [tailwindcss(), sveltekit()],
  server: {
    proxy: {
      '/api': {
        target:
          process.env.YUCCA_ADMIN_API_URL ??
          `http://localhost:${process.env.YUCCA_ADMIN_API_PORT ?? 3030}`,
        changeOrigin: false,
      },
    },
    allowedHosts: true,
  },
  test: {
    expect: { requireAssertions: true },
    environment: 'node',
    include: ['src/**/*.{test,spec}.ts'],
  },
});
