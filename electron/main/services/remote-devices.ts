import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { remoteDeviceNameSchema } from '../../../shared/remote'

const registrySchema = z
  .object({
    version: z.literal(1),
    port: z.number().int().min(0).max(65535),
    enabled: z.boolean(),
    devices: z
      .array(
        z
          .object({
            id: z.uuid(),
            name: remoteDeviceNameSchema,
            tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict(),
      )
      .max(32),
  })
  .strict()
export type RemoteRegistry = z.infer<typeof registrySchema>

export class RemoteDeviceStore {
  values: RemoteRegistry = { version: 1, port: 0, enabled: false, devices: [] }
  portableEnabled = false
  private writes = Promise.resolve()
  constructor(private readonly file: string) {}
  async load() {
    try {
      this.values = registrySchema.parse(
        JSON.parse(await readFile(this.file, 'utf8')),
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error(
          '登録端末の情報を読み込めません。PCの保存先を確認してください。',
        )
    }
    // Keep the registry format readable by older app versions. Missing
    // permission settings mean off; an existing device alone is not consent.
    try {
      const permission = z
        .object({ version: z.literal(1), enabled: z.boolean() })
        .strict()
        .parse(JSON.parse(await readFile(`${this.file}.portable.json`, 'utf8')))
      this.portableEnabled = permission.enabled
    } catch (error) {
      this.portableEnabled = false
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.error(
          '端末再生・音源保存の許可設定を読み込めないため、許可をオフにしました。',
        )
    }
  }
  update(change: (values: RemoteRegistry) => void): Promise<void> {
    const operation = this.writes.then(async () => {
      const next = structuredClone(this.values)
      change(next)
      registrySchema.parse(next)
      await mkdir(path.dirname(this.file), { recursive: true })
      await writeFile(`${this.file}.tmp`, JSON.stringify(next), { mode: 0o600 })
      await rename(`${this.file}.tmp`, this.file)
      this.values = next
    })
    this.writes = operation.catch(() => {})
    return operation
  }
  setPortablePermission(enabled: boolean): Promise<void> {
    const operation = this.writes.then(async () => {
      const file = `${this.file}.portable.json`
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(`${file}.tmp`, JSON.stringify({ version: 1, enabled }), {
        mode: 0o600,
      })
      await rename(`${file}.tmp`, file)
      this.portableEnabled = enabled
    })
    this.writes = operation.catch(() => {})
    return operation
  }
  flush() {
    return this.writes
  }
}
