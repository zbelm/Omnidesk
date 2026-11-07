import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const shared = resolve(__dirname, 'src/shared')

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@shared': shared } }
  },
  preload: {
    // Sandboxed preload cannot require arbitrary modules, so bundle everything except electron.
    plugins: [externalizeDepsPlugin({ exclude: ['zod'] })],
    resolve: { alias: { '@shared': shared } },
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].js' } } }
  },
  renderer: {
    plugins: [
      react(),
      tailwindcss(),
      {
        // Packaged builds load file://, where webRequest headers don't apply, so bake the strict CSP into the HTML.
        // Dev keeps the header-based relaxed CSP (Vite HMR needs inline scripts).
        name: 'omnidesk-csp',
        apply: 'build',
        transformIndexHtml: (html) =>
          html.replace(
            '<head>',
            `<head><meta http-equiv="Content-Security-Policy" content="${[
              "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
              "font-src 'self' data:", "connect-src 'self'", 'frame-src omni-preview:', "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'", "form-action 'none'"
            ].join('; ')}">`
          )
      }
    ],
    resolve: { alias: { '@shared': shared, '@': resolve(__dirname, 'src/renderer/src') } }
  }
})
