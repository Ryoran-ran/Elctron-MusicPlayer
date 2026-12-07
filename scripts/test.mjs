import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
await mkdir('dist-tests', { recursive: true })
await build({
  entryPoints: [
    'tests/library.test.ts',
    'tests/backup.test.ts',
    'tests/playback-timing.test.ts',
    'tests/portable-playback.test.ts',
    'tests/portable-metadata.test.ts',
    'tests/portable-diagnostics.test.ts',
    'tests/portable-signal.test.ts',
    'tests/portable-connection.test.ts',
    'tests/remote.test.ts',
    'tests/remote-certificate.test.ts',
    'tests/history.test.ts',
    'tests/updates.test.ts',
    'tests/toasts.test.ts',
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
    'tests/remote-https.test.mjs',
    'dist-tests/library.test.cjs',
    'dist-tests/backup.test.cjs',
    'dist-tests/playback-timing.test.cjs',
    'dist-tests/portable-playback.test.cjs',
    'dist-tests/portable-metadata.test.cjs',
    'dist-tests/portable-diagnostics.test.cjs',
    'dist-tests/portable-signal.test.cjs',
    'dist-tests/portable-connection.test.cjs',
    'dist-tests/remote.test.cjs',
    'dist-tests/remote-certificate.test.cjs',
    'dist-tests/history.test.cjs',
    'dist-tests/updates.test.cjs',
    'dist-tests/toasts.test.cjs',
  ],
  {
    stdio: 'inherit',
  },
)
if (result.error) console.error(result.error)
process.exit(result.status ?? 1)
