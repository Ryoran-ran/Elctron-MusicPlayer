import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
await mkdir('dist-tests', { recursive: true })
await build({
  entryPoints: ['tests/library.test.ts'],
  outfile: 'dist-tests/library.test.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['better-sqlite3', 'sharp'],
})
const result = spawnSync(
  process.execPath,
  ['--test', 'dist-tests/library.test.cjs'],
  {
    stdio: 'inherit',
  },
)
if (result.error) console.error(result.error)
process.exit(result.status ?? 1)
