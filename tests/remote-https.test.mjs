import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { X509Certificate } from 'node:crypto'
import { createServer, request } from 'node:https'
import { prepareRemoteHTTPS } from '../scripts/remote-https.mjs'

test('local HTTPS certificates validate with the explicitly trusted CA and retain that CA when the PC address changes', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dance-local-ca-'))
  let server
  try {
    const files = await prepareRemoteHTTPS({
      directory,
      addresses: ['127.0.0.1', '192.168.1.2'],
    })
    const cert = new X509Certificate(await readFile(files.certificate))
    const ca = await readFile(files.ca)
    assert.equal(cert.checkIP('192.168.1.2'), '192.168.1.2')
    assert.equal(cert.checkIP('192.168.1.3'), undefined)
    assert.deepEqual(await readFile(files.install), new X509Certificate(ca).raw)
    assert.equal((await stat(files.key)).mode & 0o777, 0o600)
    assert.equal((await stat(files.caKey)).mode & 0o777, 0o600)
    const same = await prepareRemoteHTTPS({
      directory,
      addresses: ['192.168.1.2'],
    })
    assert.equal(same.renewed, false)
    assert.equal(same.fingerprint, files.fingerprint)
    const moved = await prepareRemoteHTTPS({
      directory,
      addresses: ['192.168.1.3'],
    })
    assert.equal(moved.renewed, true)
    assert.deepEqual(await readFile(files.ca), ca)
    server = createServer(
      {
        cert: await readFile(moved.certificate),
        key: await readFile(moved.key),
      },
      (_req, res) => {
        res.writeHead(204)
        res.end()
      },
    )
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `https://127.0.0.1:${server.address().port}/`
    const get = (options) =>
      new Promise((resolve, reject) => {
        const req = request(url, options, (res) => {
          res.resume()
          res.once('end', () => resolve(res.statusCode))
        })
        req.once('error', reject)
        req.end()
      })
    assert.equal(await get({ ca }), 204)
    await assert.rejects(
      get({ ca, servername: 'wrong.example' }),
      /altname|hostname/i,
    )
    await assert.rejects(get({}), /self.signed|certificate|issuer/i)
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
})

test('local HTTPS setup rejects public addresses and does not silently replace an incomplete trusted CA', async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), 'dance-local-ca-invalid-'),
  )
  try {
    await assert.rejects(
      prepareRemoteHTTPS({ directory, addresses: ['8.8.8.8'] }),
      /LAN/,
    )
    await writeFile(path.join(directory, 'ca.pem'), 'preserve incomplete CA')
    await assert.rejects(
      prepareRemoteHTTPS({ directory, addresses: ['127.0.0.1'] }),
      /片方/,
    )
    assert.equal(
      await readFile(path.join(directory, 'ca.pem'), 'utf8'),
      'preserve incomplete CA',
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
