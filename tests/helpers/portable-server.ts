import { spawn, type ChildProcess } from 'node:child_process'
import { readFile } from 'node:fs/promises'

export const PORTABLE = 'http://localhost:4174/'

export async function server() {
  // Reuse only this workspace's static build; never stop a user-started server.
  const existing = await fetch(`${PORTABLE}sw.js`)
    .then((response) => (response.ok ? response.text() : null))
    .catch(() => null)
  if (
    existing !== null &&
    existing === (await readFile('out/portable/sw.js', 'utf8'))
  )
    return null
  const child = spawn(process.execPath, ['portable/scripts/serve.mjs'], {
    env: {
      ...process.env,
      PORTABLE_BASE: '/',
      PORTABLE_PORT: '4174',
      PORTABLE_HOST: '127.0.0.1',
      DANCE_PWA_CERT: '',
      DANCE_PWA_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) =>
      reject(new Error(`PWA test server exited: ${code}`)),
    )
    child.stdout!.on('data', (data) => {
      if (String(data).includes('Portable PWA:')) resolve()
    })
  })
  return child
}
export async function stopServer(child: ChildProcess | null) {
  if (!child || child.exitCode !== null) return
  const ended = new Promise<void>((resolve) =>
    child.once('exit', () => resolve()),
  )
  child.kill()
  await ended
}
