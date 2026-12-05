import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
await mkdir('dist-tests', { recursive: true })
await build({
  entryPoints: [
    'tests/library.test.ts',
    'tests/backup.test.ts',
    'tests/playback-timing.test.ts',
    'tests/remote.test.ts',
    'tests/history.test.ts',
    'tests/updates.test.ts',
  ],
  outdir: 'dist-tests',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['better-sqlite3', 'sharp'],
})
const result = spawnSync(
  process.execPath,
  [
    '--test',
    'tests/release-workflow.test.mjs',
    'dist-tests/library.test.cjs',
    'dist-tests/backup.test.cjs',
    'dist-tests/playback-timing.test.cjs',
    'dist-tests/remote.test.cjs',
    'dist-tests/history.test.cjs',
    'dist-tests/updates.test.cjs',
  ],
  {
    stdio: 'inherit',
  },
)
if (result.error) console.error(result.error)
process.exit(result.status ?? 1)
