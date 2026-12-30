import { build } from 'esbuild'
import { cpSync } from 'node:fs'

await build({
  entryPoints: { main: 'electron/main.ts', preload: 'electron/preload.ts', 'worker-preload': 'electron/worker-preload.ts' },
  outdir: 'out', outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'],
})
cpSync('build/tray', 'out/icons', { recursive: true })
