import { builtinModules } from 'node:module'
import { defineConfig } from 'vite'

// Bundle for the PDF utility process (src/main/pdf-worker.ts → pdf-worker.js).
// Separate from vite.main.config.ts, whose lib config pins the output to main.js.
// pdfjs-dist stays external and is loaded from node_modules at runtime.
const external = [
  'electron',
  'pdfjs-dist',
  'pdfjs-dist/legacy/build/pdf.mjs',
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`)
]

export default defineConfig({
  build: {
    lib: {
      entry: 'src/main/pdf-worker.ts',
      fileName: () => 'pdf-worker.js',
      formats: ['cjs']
    },
    rollupOptions: { external }
  }
})
