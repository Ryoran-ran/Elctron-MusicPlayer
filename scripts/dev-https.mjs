import { spawn, spawnSync } from 'node:child_process'
import { prepareRemoteHTTPS, printHTTPSSetup } from './remote-https.mjs'

try {
  const files = await prepareRemoteHTTPS()
  printHTTPSSetup(files)
  const npm = process.env.npm_execpath
  if (!npm) throw new Error('npm run dev:https から起動してください。')
  const build = spawnSync(process.execPath, [npm, 'run', 'build'], {
    stdio: 'inherit',
  })
  if (build.status !== 0)
    throw new Error('PC版のビルドに失敗したためHTTPS起動を中止しました。')
  const child = spawn(process.execPath, [npm, 'run', 'dev'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      DANCE_REMOTE_CERT: files.certificate,
      DANCE_REMOTE_KEY: files.key,
      DANCE_REMOTE_CA: files.ca,
    },
  })
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => child.kill(signal))
  child.once('error', (error) => {
    console.error(error.message)
    process.exitCode = 1
  })
  child.once('exit', (code) => {
    process.exitCode = code ?? 1
  })
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
