import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { localDictPlugin } from './vite-plugin-local-dict.ts'
import { groqApiPlugin } from './vite-plugin-groq-api.ts'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), localDictPlugin(), groqApiPlugin()],
  optimizeDeps: {
    include: ['pdfjs-dist/legacy/build/pdf.mjs', 'epubjs', 'jszip'],
  },
  worker: {
    format: 'es',
  },
})
