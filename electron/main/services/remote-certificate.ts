import { X509Certificate } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open } from 'node:fs/promises'
import path from 'node:path'
import type { RemoteCertificateInfo } from '../../../shared/remote'

export class RemoteCertificateService {
  constructor(
    private readonly options: {
      caPath?: string
      serverCertificatePath?: string
      exportRoot: string
    },
  ) {}

  private async readCertificate(file: string) {
    if ((await lstat(file)).isSymbolicLink())
      throw new Error('証明書の保存場所を確認してください。')
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size < 1 || info.size > 128 * 1024)
        throw new Error('証明書を読み込めません。')
      return new X509Certificate(await handle.readFile())
    } finally {
      await handle.close()
    }
  }
  private async certificate() {
    if (!this.options.caPath || !this.options.serverCertificatePath)
      throw new Error('HTTPS用の証明書が準備されていません。')
    const [ca, server] = await Promise.all([
      this.readCertificate(this.options.caPath),
      this.readCertificate(this.options.serverCertificatePath),
    ])
    if (!ca.ca || !server.checkIssued(ca) || !server.verify(ca.publicKey))
      throw new Error('このPCのHTTPS用証明書と一致しません。')
    if (
      new Date(ca.validFrom).getTime() > Date.now() ||
      new Date(ca.validTo).getTime() <= Date.now()
    )
      throw new Error('証明書の有効期間を確認してください。')
    return ca
  }
  async info(): Promise<RemoteCertificateInfo> {
    try {
      const ca = await this.certificate()
      return {
        available: true,
        canNativeShare: process.platform === 'darwin',
        name: ca.subject.replace(/^CN=/, ''),
        fingerprint: ca.fingerprint256,
      }
    } catch {
      return { available: false }
    }
  }
  async shareFile(): Promise<string> {
    const ca = await this.certificate()
    // Re-encode the parsed public certificate. Never share the source file:
    // a PEM bundle could also contain a private key or unrelated information.
    const root = this.options.exportRoot
    const directory = path.join(root, ca.fingerprint256.replace(/:/g, ''))
    for (const dir of [root, directory]) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const info = await lstat(dir)
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new Error('証明書の共有用フォルダーを確認してください。')
    }
    const file = path.join(directory, 'Dance-Music-Local-CA.cer')
    await this.writePublicCertificate(file, ca)
    return file
  }
  async saveFile(file: string): Promise<void> {
    if (path.extname(file).toLowerCase() !== '.cer')
      throw new Error('拡張子.cerで保存してください。')
    await this.writePublicCertificate(file, await this.certificate())
  }
  private async writePublicCertificate(file: string, ca: X509Certificate) {
    const existing = await lstat(file).catch(
      (failure: NodeJS.ErrnoException) => {
        if (failure.code === 'ENOENT') return null
        throw failure
      },
    )
    if (existing && (!existing.isFile() || existing.isSymbolicLink()))
      throw new Error('証明書の保存先を確認してください。')
    const handle = await open(
      file,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
      0o600,
    )
    try {
      if (!(await handle.stat()).isFile())
        throw new Error('証明書の共有用ファイルを確認してください。')
      await handle.truncate(0)
      await handle.writeFile(ca.raw)
    } finally {
      await handle.close()
    }
  }
}
