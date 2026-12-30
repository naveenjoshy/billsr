import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      // Root.jsx registers the worker, so the customer page can skip it.
      injectRegister: false,
      includeAssets: ['favicon.png', 'pwa-192x192.png', 'pwa-512x512.png'],
      manifest: {
        name: 'Billsr',
        short_name: 'Billsr',
        description: 'Billsr — Daily collection, agent management, customer onboarding, and bank ledger platform.',
        theme_color: '#182232',
        background_color: '#090d16',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        // The plugin only sets these itself when it also injects the registration.
        skipWaiting: true,
        clientsClaim: true,
        // /customer always comes from the network, even where staff have installed the app.
        navigateFallbackDenylist: [/^\/api\//, /^\/socket\.io\//, /^\/customer\/?(\?|$)/],
        runtimeCaching: [
          {
            urlPattern: /^\/api\//,
            handler: 'NetworkOnly',
          },
        ],
      },
    }),
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/socket.io': {
        target: 'http://localhost:3000',
        ws: true,
      },
    },
  },
})
