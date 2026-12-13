import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import path from 'node:path'
import {
  defaultPreferences,
  preferencesSchema,
  playbackPreferencesSchema,
} from '../../../shared/validation'
import type { Preferences } from '../../../shared/types'

export class PreferenceStore {
  values: Preferences = { ...defaultPreferences }
  private writes = Promise.resolve()
  constructor(private readonly directory: string) {}

  async load(): Promise<void> {
    try {
      this.values = preferencesSchema.parse(
        JSON.parse(
          await readFile(path.join(this.directory, 'preferences.json'), 'utf8'),
        ),
      )
    } catch {
      this.values = { ...defaultPreferences }
    }
  }

  updatePlayback(input: unknown): Promise<void> {
    Object.assign(this.values, playbackPreferencesSchema.parse(input))
    return this.save()
  }

  save(): Promise<void> {
    return this.enqueue(() => this.write(this.values))
  }

  updateDisplay(
    values: Partial<
      Pick<
        Preferences,
        | 'tagPriority'
        | 'showOtherTagSuggestions'
        | 'tempoUnit'
        | 'sidebarCollapsed'
      >
    >,
  ): Promise<void> {
    return this.enqueue(async () => {
      await this.write({ ...this.values, ...values })
      Object.assign(this.values, values)
    })
  }

  private async write(values: Preferences) {
    const contents = JSON.stringify(values, null, 2)
    await mkdir(this.directory, { recursive: true })
    const target = path.join(this.directory, 'preferences.json')
    await writeFile(`${target}.tmp`, contents, { mode: 0o600 })
    await rename(`${target}.tmp`, target)
  }

  private enqueue(write: () => Promise<void>) {
    const operation = this.writes.then(write)
    this.writes = operation.catch(() => {})
    return operation
  }

  flush(): Promise<void> {
    return this.writes
  }
}
