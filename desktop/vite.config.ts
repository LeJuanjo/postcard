import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  base: './',
  build: { outDir: 'out/ui', emptyOutDir: true, rollupOptions: { input: ['index.html', 'worker.html'] } },
  test: { include: ['tests/*.test.ts'] },
})
