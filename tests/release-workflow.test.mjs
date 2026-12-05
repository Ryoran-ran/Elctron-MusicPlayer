import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath, URL } from 'node:url'

const script = fileURLToPath(
  new URL('../scripts/plan-release.mjs', import.meta.url),
)
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-release-plan-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  git('init', '--quiet')
  git(
    '-c',
    'user.name=Release Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'fixture',
  )
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ version: '0.1.1' }),
  )
  await writeFile(
    path.join(root, 'package-lock.json'),
    JSON.stringify({
      version: '0.1.1',
      packages: { '': { version: '0.1.1' } },
    }),
  )
  await writeFile(
    path.join(root, 'CHANGELOG.md'),
    '# 更新履歴\n\n## 0.1.1\n\n修正内容\n',
  )
  const output = path.join(root, 'outputs')
  return {
    root,
    git,
    async run(ref, event = 'push') {
      await writeFile(output, '')
      const result = spawnSync(process.execPath, [script], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_REF: ref,
          GITHUB_EVENT_NAME: event,
          GITHUB_OUTPUT: output,
        },
      })
      const values = Object.fromEntries(
        (await readFile(output, 'utf8'))
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => line.split('=')),
      )
      return { ...result, values }
    },
  }
}

test('main push and manual run plan a release for an untagged package version without creating a tag early', async (t) => {
  const f = await fixture(t)
  f.git('tag', 'v0.1.0')
  for (const event of ['push', 'workflow_dispatch']) {
    const result = await f.run('refs/heads/main', event)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.values, {
      tag: 'v0.1.1',
      build: 'true',
      draft: 'true',
    })
    assert.equal(f.git('tag', '--list', 'v0.1.1').toString(), '')
  }
})

test('ordinary main merges with an existing version skip builds and preserve the original tag', async (t) => {
  const f = await fixture(t)
  f.git('tag', 'v0.1.1')
  const original = f.git('rev-parse', 'v0.1.1').toString()
  f.git(
    '-c',
    'user.name=Release Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'another merge',
  )
  for (const event of ['push', 'workflow_dispatch']) {
    const result = await f.run('refs/heads/main', event)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.values, {
      tag: 'v0.1.1',
      build: 'false',
      draft: 'false',
    })
    assert.equal(f.git('rev-parse', 'v0.1.1').toString(), original)
  }
})

test('explicit version tag builds can still create or retry a draft release', async (t) => {
  const f = await fixture(t)
  f.git('tag', 'v0.1.1')
  for (const event of ['push', 'workflow_dispatch']) {
    const result = await f.run('refs/tags/v0.1.1', event)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.values, {
      tag: 'v0.1.1',
      build: 'true',
      draft: 'true',
    })
  }
})

test('feature branch manual runs build artifacts without creating a release', async (t) => {
  const f = await fixture(t)
  const result = await f.run('refs/heads/feature/test', 'workflow_dispatch')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.values, {
    tag: 'v0.1.1',
    build: 'true',
    draft: 'false',
  })
})

test('mismatched tags and unsupported events fail before producing release outputs', async (t) => {
  const f = await fixture(t)
  for (const [ref, event] of [
    ['refs/tags/v0.1.0', 'push'],
    ['refs/heads/feature/test', 'push'],
    ['refs/heads/main', 'pull_request'],
  ]) {
    const result = await f.run(ref, event)
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.values, {})
  }
})

test('a missing changelog or mismatched lockfile prevents automatic release planning', async (t) => {
  const f = await fixture(t)
  await writeFile(path.join(f.root, 'CHANGELOG.md'), '# 更新履歴\n\n## 0.1.0\n')
  let result = await f.run('refs/heads/main')
  assert.notEqual(result.status, 0)
  assert.deepEqual(result.values, {})
  await writeFile(path.join(f.root, 'CHANGELOG.md'), '## 0.1.1\n')
  await writeFile(
    path.join(f.root, 'package-lock.json'),
    JSON.stringify({
      version: '0.1.0',
      packages: { '': { version: '0.1.0' } },
    }),
  )
  result = await f.run('refs/heads/main')
  assert.notEqual(result.status, 0)
  assert.deepEqual(result.values, {})
})
