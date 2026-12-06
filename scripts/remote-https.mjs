import { execFileSync } from 'node:child_process'
import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  X509Certificate,
} from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL, URL } from 'node:url'

export const HTTPS_DIRECTORY = fileURLToPath(
  new URL('../.remote-https/', import.meta.url),
)
export function lanAddresses() {
  return [
    ...new Set(
      Object.values(networkInterfaces()).flatMap((items) =>
        (items ?? [])
          .filter((item) => !item.internal && item.family === 'IPv4')
          .map((item) => item.address),
      ),
    ),
  ].filter(privateIPv4)
}
function privateIPv4(address) {
  if (isIP(address) !== 4) return false
  const [a, b] = address.split('.').map(Number)
  return (
    a === 127 ||
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254)
  )
}
async function exists(file) {
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink())
      throw new Error(
        '証明書の保存先に通常のファイル以外があります。保存先を確認してください。',
      )
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}
function openssl(args) {
  try {
    return execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    // Never print a command's private key or raw subprocess output.
    throw new Error(
      error.code === 'ENOENT'
        ? 'OpenSSLが見つかりません。OpenSSLを用意してから実行してください。'
        : 'HTTPS証明書を作成できませんでした。保存先とOpenSSLの動作を確認してください。',
    )
  }
}
function matchingKey(cert, key) {
  return cert.publicKey.export({ type: 'spki', format: 'der' }).equals(
    createPublicKey(createPrivateKey(key)).export({
      type: 'spki',
      format: 'der',
    }),
  )
}
export async function prepareRemoteHTTPS({
  directory = HTTPS_DIRECTORY,
  addresses = lanAddresses(),
} = {}) {
  if (!addresses.every(privateIPv4))
    throw new Error('証明書の対象は同じLAN内のIPv4アドレスにしてください。')
  addresses = [...new Set(['127.0.0.1', ...addresses])].sort()
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error('証明書の保存先を通常のフォルダーにしてください。')
  await chmod(directory, 0o700)
  const files = {
    ca: path.join(directory, 'ca.pem'),
    caKey: path.join(directory, 'ca-key.pem'),
    certificate: path.join(directory, 'server.pem'),
    key: path.join(directory, 'server-key.pem'),
    install: path.join(directory, 'Dance-Music-Local-CA.cer'),
  }
  const lockPath = path.join(directory, '.setup.lock')
  let lock
  try {
    lock = await open(lockPath, 'wx', 0o600)
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new Error(
        'HTTPS証明書の設定が実行中です。処理が終わってから実行してください。',
      )
    throw error
  }
  let staging
  try {
    const hasCA = await exists(files.ca)
    if (hasCA !== (await exists(files.caKey)))
      throw new Error(
        'CA証明書と秘密鍵の片方がありません。信頼済みCAを勝手に作り直さず、保存先を確認してください。',
      )
    staging = await mkdtemp(path.join(directory, '.creating-'))
    if (!hasCA) {
      const name = `Dance Music Local CA ${randomBytes(4).toString('hex')}`
      await writeFile(
        path.join(staging, 'ca.cnf'),
        `[req]\ndistinguished_name=dn\nx509_extensions=ca\nprompt=no\n[dn]\nCN=${name}\n[ca]\nbasicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n`,
        { mode: 0o600 },
      )
      openssl([
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-sha256',
        '-days',
        '3650',
        '-config',
        path.join(staging, 'ca.cnf'),
        '-keyout',
        path.join(staging, 'ca-key.pem'),
        '-out',
        path.join(staging, 'ca.pem'),
      ])
      await chmod(path.join(staging, 'ca-key.pem'), 0o600)
      await rename(path.join(staging, 'ca-key.pem'), files.caKey)
      await rename(path.join(staging, 'ca.pem'), files.ca)
    }
    const ca = new X509Certificate(await readFile(files.ca))
    if (
      !ca.ca ||
      new Date(ca.validTo).getTime() < Date.now() + 7 * 86400000 ||
      !matchingKey(ca, await readFile(files.caKey))
    )
      throw new Error(
        'CA証明書が期限切れか、秘密鍵と一致しません。iPhoneで信頼したCAの更新が必要です。',
      )
    await chmod(files.caKey, 0o600)
    let reuse = false
    if ((await exists(files.certificate)) && (await exists(files.key))) {
      const cert = new X509Certificate(await readFile(files.certificate))
      reuse =
        cert.verify(ca.publicKey) &&
        new Date(cert.validTo).getTime() > Date.now() + 7 * 86400000 &&
        addresses.every((address) => cert.checkIP(address)) &&
        !!cert.checkHost('localhost') &&
        matchingKey(cert, await readFile(files.key))
    }
    if (!reuse) {
      await writeFile(
        path.join(staging, 'server.cnf'),
        `[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=Dance Music PC\n[server]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=@names\n[names]\nDNS.1=localhost\n${addresses.map((address, index) => `IP.${index + 1}=${address}`).join('\n')}\n`,
        { mode: 0o600 },
      )
      openssl([
        'req',
        '-new',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-sha256',
        '-config',
        path.join(staging, 'server.cnf'),
        '-keyout',
        path.join(staging, 'server-key.pem'),
        '-out',
        path.join(staging, 'server.csr'),
      ])
      openssl([
        'x509',
        '-req',
        '-in',
        path.join(staging, 'server.csr'),
        '-CA',
        files.ca,
        '-CAkey',
        files.caKey,
        '-set_serial',
        `0x${randomBytes(16).toString('hex')}`,
        '-days',
        '90',
        '-sha256',
        '-extfile',
        path.join(staging, 'server.cnf'),
        '-extensions',
        'server',
        '-out',
        path.join(staging, 'server.pem'),
      ])
      await chmod(path.join(staging, 'server-key.pem'), 0o600)
      await rename(path.join(staging, 'server-key.pem'), files.key)
      await rename(path.join(staging, 'server.pem'), files.certificate)
    }
    await chmod(files.key, 0o600)
    await writeFile(files.install, ca.raw, { mode: 0o600 })
    return {
      ...files,
      addresses,
      fingerprint: ca.fingerprint256,
      renewed: !reuse,
    }
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true })
    await lock.close()
    await unlink(lockPath)
  }
}
export function printHTTPSSetup(result) {
  console.log(`iPhoneへ送る公開証明書: ${result.install}`)
  console.log(`証明書のSHA-256指紋: ${result.fingerprint}`)
  console.log(
    'iPhoneでこの証明書をインストールし、「一般 → 情報 → 証明書信頼設定」で信頼を有効にしてください。',
  )
  console.log(
    '秘密鍵（*-key.pem）はこのPCに残してください。OSへの信頼設定の変更は自動実行しません。',
  )
  console.log(`PCの対象アドレス: ${result.addresses.join(', ')}`)
}
if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  try {
    printHTTPSSetup(await prepareRemoteHTTPS())
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
