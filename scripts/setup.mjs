import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
// Electron 45 ships an explicit installer, rather than an automatic install hook.
const result = spawnSync(
  process.execPath,
  ['node_modules/electron/install.js'],
  { stdio: 'inherit' },
)
if (result.status !== 0) process.exit(result.status ?? 1)
// better-sqlite3 13 uses Node-API prebuilds shared by Node and Electron.
const Database = require('better-sqlite3')
const database = new Database(':memory:')
database.close()
