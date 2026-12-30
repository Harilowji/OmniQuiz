import { defineConfig } from 'vite';
import path from 'path';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      manifestFilename: 'manifest.json',
      includeAssets: [
        'assets/favicon.svg',
        'assets/logo-icon.svg',
        'assets/logo-brand.svg',
        'assets/logo.png',
        'assets/logo.svg',
      ],
      manifest: {
        name: 'OmniQuiz FE — Ôn thi trắc nghiệm chuẩn FE ĐH FPT',
        short_name: 'OmniQuiz FE',
        description:
          'Công cụ web local-first giúp sinh viên ĐH FPT upload đề trắc nghiệm DOCX/PDF/TXT/Quizlet để luyện tập và thi thử chuẩn EOS Client.',
        theme_color: '#0f172a',
        background_color: '#0f172a',
        display: 'standalone',
        start_url: '/',
        icons: [
          {
            src: 'assets/logo-icon.svg',
            sizes: '192x192',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
          {
            src: 'assets/logo.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 15 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,json}'],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.(?:googleapis|gstatic)\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: {
                maxEntries: 20,
                maxAgeSeconds: 365 * 24 * 60 * 60,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  worker: {
    format: 'es',
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.{test,spec}.ts'],
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/dexie')) return 'dexie';
          if (id.includes('node_modules/katex')) return 'katex';
          if (id.includes('node_modules/dompurify')) return 'dompurify';
          if (id.includes('node_modules/lucide')) return 'lucide';
          if (id.includes('node_modules/jszip')) return 'jszip';
        },
      },
    },
  },
  server: {
    port: 5173,
  },
});
