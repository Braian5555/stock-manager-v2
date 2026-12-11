/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/**
 * La app se publica en Firebase Hosting (https://stock-manager-a7cf7.web.app/), en la raíz.
 * Toda ruta (JS, CSS, manifest, service worker, iconos) se resuelve contra BASE.
 * Se puede sobrescribir con VITE_BASE_PATH (por ejemplo "/stock-manager/" para publicar en una subcarpeta).
 */
const BASE = process.env.VITE_BASE_PATH ?? '/';

export default defineConfig({
  base: BASE,
  define: { __APP_VERSION__: JSON.stringify(process.env.APP_VERSION ?? pkg.version) },
  plugins: [
    react(),
    VitePWA({
      // "prompt": la nueva versión se descarga, pero sólo se activa cuando el usuario
      // acepta "Actualizar". Nunca queda un SW viejo sirviendo archivos para siempre.
      registerType: 'prompt',
      injectRegister: false,
      // En desarrollo no hay service worker: evita cachés que rompan las pruebas.
      devOptions: { enabled: false },
      includeAssets: ['favicon.svg', 'favicon.png', 'brand/orillas-logo.png', 'icons/apple-touch-icon.png'],
      manifestFilename: 'manifest.webmanifest',
      manifest: {
        id: BASE,
        name: 'Orillas',
        short_name: 'Orillas',
        description: 'Stock del depósito y de cada punto, remitos, facturas, producción y conteos. Funciona sin conexión.',
        lang: 'es',
        dir: 'ltr',
        // Al abrir la app instalada se entra al inicio (con el Salón apagado, el Stock).
        start_url: `${BASE}#/`,
        scope: BASE,
        display: 'standalone',
        orientation: 'any',
        background_color: '#ebe6dc',
        theme_color: '#1f4049',
        categories: ['business', 'productivity'],
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Precache versionado por hash de contenido: cada build genera nuevas revisiones.
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest,woff2}'],
        // Dependencias opcionales de jsPDF (render de HTML/SVG) que la app nunca usa:
        // no se precachean para no descargar ~650 KB innecesarios al instalar.
        globIgnores: ['**/html2canvas-*.js', '**/purify.es-*.js', '**/index.es-*.js'],
        cleanupOutdatedCaches: true,
        // Fallback de navegación SOLO para documentos HTML dentro del scope.
        navigateFallback: 'index.html',
        // /__/ son las rutas reservadas de Firebase Hosting (inicio de sesión con Google: /__/auth/handler
        // y /__/auth/iframe). Si el service worker las contesta con index.html, el login nunca termina.
        navigateFallbackDenylist: [/\/[^/?]+\.[^/]+$/, /^\/__\//],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        clientsClaim: false,
        skipWaiting: false,
      },
    }),
  ],
  build: {
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
    setupFiles: ['tests/unit/setup.ts'],
  },
});
