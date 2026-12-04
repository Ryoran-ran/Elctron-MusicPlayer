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
  flush() {
    return this.writes
  }
}
