import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import { sveltekit } from '@sveltejs/kit/vite';
import path from 'node:path';

export default defineConfig({
  plugins: [tailwindcss(), sveltekit()],

  // The orchestration-ui catalog is activated on its copy of svelte-i18n-lingui; a second copy
  // loaded later re-activates an empty catalog and every interpolated message renders as `{0}`.
  resolve: {
    dedupe: ['svelte-i18n-lingui'],
  },

  ssr: {
    noExternal: ['orchestration-ui'],
  },

  server: {
    proxy: {
      '/api': {
        target:
          process.env.YUCCA_API_URL ??
          `http://localhost:${process.env.YUCCA_API_PORT}/`,
        secure: true,
        changeOrigin: true,
        ws: true,
      },
    },
    allowedHosts: true,
  },

  test: {
    expect: { requireAssertions: true },

    projects: [
      {
        extends: './vite.config.ts',

        resolve: {
          alias: {
            '$env/dynamic/public': path.resolve(
              './src/test-mocks/env-dynamic-public.ts',
            ),
          },
        },

        test: {
          name: 'client',

          browser: {
            enabled: true,
            provider: playwright({
              contextOptions: {
                timezoneId: 'America/Los_Angeles',
                locale: 'en-GB',
              },
            }),
            instances: [{ browser: 'chromium', headless: true }],
          },

          include: ['src/**/*.svelte.{test,spec}.{js,ts}'],
          exclude: ['src/lib/server/**'],
        },
      },

      {
        extends: './vite.config.ts',

        test: {
          name: 'server',
          environment: 'node',
          include: ['src/**/*.{test,spec}.{js,ts}'],
          exclude: ['src/**/*.svelte.{test,spec}.{js,ts}'],
        },
      },
    ],
  },
});
