import { readFile } from 'node:fs/promises'

const manifest = JSON.parse(await readFile('package.json', 'utf8'))
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'))
const version = manifest.version
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
  throw new Error('配布版のバージョンは 0.1.0 の形式で設定してください。')
if (lock.version !== version || lock.packages[''].version !== version)
  throw new Error(
    'package.jsonとpackage-lock.jsonのバージョンが一致しません。npm versionを使って更新してください。',
  )
const tag = process.argv[2]
if (tag && tag !== `v${version}`)
  throw new Error(`タグ ${tag} とアプリ v${version} が一致しません。`)
const changelog = await readFile('CHANGELOG.md', 'utf8')
if (!changelog.includes(`## ${version}\n`))
  throw new Error(`CHANGELOG.mdに ${version} の更新内容を追記してください。`)
console.log(`Release version verified: v${version}`)
