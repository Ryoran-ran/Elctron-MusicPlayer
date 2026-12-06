import { test } from 'node:test'
import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import {
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RemoteCertificateService } from '../electron/main/services/remote-certificate'
import { createTestCA } from './helpers/certificate'

test('certificate sharing exports only the parsed public DER, even when the source contains a private key', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dance-cert-share-'))
  try {
    const { cert, key } = await createTestCA(directory, 'Dance Music test CA')
    const ca = new X509Certificate(await readFile(cert))
    const bundle = path.join(directory, 'bundle.pem')
    await writeFile(
      bundle,
      Buffer.concat([await readFile(cert), await readFile(key)]),
    )
    const service = new RemoteCertificateService({
      caPath: bundle,
      serverCertificatePath: cert,
      exportRoot: path.join(directory, 'public'),
    })
    const info = await service.info()
    assert.equal(info.available, true)
    if (!info.available) throw new Error('Certificate missing')
    assert.equal(info.fingerprint, ca.fingerprint256)
    assert.equal(info.name, 'Dance Music test CA')
    const file = await service.shareFile()
    assert.equal(path.basename(file), 'Dance-Music-Local-CA.cer')
    assert.deepEqual(await readFile(file), ca.raw)
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.equal(
      (await readFile(file)).includes(Buffer.from('PRIVATE KEY')),
      false,
    )
    assert.deepEqual(await service.shareFile(), file)
    // Saving is independent of the OS-specific share menu and strips the same bundle.
    const saved = path.join(directory, 'saved.cer')
    await writeFile(
      saved,
      'existing file with a longer obsolete certificate'.repeat(100),
    )
    await service.saveFile(saved)
    assert.deepEqual(await readFile(saved), ca.raw)
    const originalKey = await readFile(key)
    await assert.rejects(service.saveFile(key), /拡張子/)
    assert.deepEqual(await readFile(key), originalKey)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('certificate sharing rejects unrelated roots, private keys, source and output symlinks', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dance-cert-invalid-'))
  try {
    const first = await createTestCA(directory, 'first')
    const second = await createTestCA(directory, 'second')
    const options = {
      caPath: first.cert,
      serverCertificatePath: first.cert,
      exportRoot: path.join(directory, 'public'),
    }
    for (const caPath of [second.cert, first.key, undefined]) {
      const service = new RemoteCertificateService({ ...options, caPath })
      assert.deepEqual(await service.info(), { available: false })
      await assert.rejects(service.shareFile())
    }
    const linked = path.join(directory, 'linked.pem')
    await symlink(first.cert, linked)
    assert.deepEqual(
      await new RemoteCertificateService({ ...options, caPath: linked }).info(),
      { available: false },
    )
    const service = new RemoteCertificateService(options)
    const file = await service.shareFile()
    const protectedFile = path.join(directory, 'protected.txt')
    await writeFile(protectedFile, 'preserve')
    await rm(file)
    await symlink(protectedFile, file)
    await assert.rejects(service.shareFile())
    await assert.rejects(service.saveFile(file))
    assert.equal(await readFile(protectedFile, 'utf8'), 'preserve')
    await rm(options.exportRoot, { recursive: true })
    await symlink(directory, options.exportRoot)
    await assert.rejects(service.shareFile())
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
