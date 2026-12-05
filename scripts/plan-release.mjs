import { execFileSync } from 'node:child_process'
import { appendFile, readFile } from 'node:fs/promises'
import { fileURLToPath, URL } from 'node:url'

const ref = process.env.GITHUB_REF ?? ''
const event = process.env.GITHUB_EVENT_NAME
const main = ref === 'refs/heads/main'
const tagged = ref.startsWith('refs/tags/')
if (
  !['push', 'workflow_dispatch'].includes(event) ||
  (event === 'push' && !main && !tagged)
)
  throw new Error(
    'main・バージョンタグへのpush、または手動実行で使用してください。',
  )

execFileSync(
  process.execPath,
  [
    fileURLToPath(new URL('./check-release.mjs', import.meta.url)),
    tagged ? ref.slice('refs/tags/'.length) : '',
  ],
  { stdio: 'inherit' },
)
const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const tag = `v${version}`
const alreadyTagged =
  execFileSync('git', ['tag', '--list', tag], { encoding: 'utf8' }).trim() ===
  tag
const build = !main || !alreadyTagged
const draft = build && (main || tagged)
await appendFile(
  process.env.GITHUB_OUTPUT,
  `tag=${tag}\nbuild=${build}\ndraft=${draft}\n`,
)
console.log(
  !build
    ? `${tag} は作成済みのため、同じバージョンの配布をスキップします。`
    : draft
      ? `${tag} の検証後、タグとリリースの下書きを作成します。`
      : 'main以外のブランチではビルド成果物だけを作成します。',
)
