import {
  normalizePortableRegistration,
  parsePortableConnection,
} from '../../../shared/portable'

const KEY = 'dance-portable-connection-v1'
type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>
export interface ConnectionPreferences {
  version: 1
  url: string
  name: string
}
export function connectionBase(input: string): string | null {
  try {
    return parsePortableConnection(normalizePortableRegistration(input)).base
  } catch {
    return null
  }
}
export function readConnectionPreferences(
  storage?: PreferenceStorage,
): ConnectionPreferences | null {
  try {
    const value = JSON.parse((storage ?? localStorage).getItem(KEY) ?? 'null')
    return value?.version === 1 &&
      typeof value.url === 'string' &&
      value.url.length <= 4096 &&
      (!value.url || connectionBase(value.url)) &&
      typeof value.name === 'string' &&
      value.name.length <= 40
      ? { version: 1, url: value.url, name: value.name }
      : null
  } catch {
    return null
  }
}
// Synchronous draft storage also survives an immediate reload after typing/QR.
// Only complete valid URLs replace the last saved URL; clearing is explicit.
export function saveConnectionPreferences(
  url: string,
  name: string,
  storage?: PreferenceStorage,
) {
  const target = storage ?? localStorage
  const previous = readConnectionPreferences(target)
  const value: ConnectionPreferences = {
    version: 1,
    url:
      url.length <= 4096 && connectionBase(url)
        ? url.trim()
        : (previous?.url ?? ''),
    name: name.trim().slice(0, 40) || previous?.name || '持ち出し端末',
  }
  target.setItem(KEY, JSON.stringify(value))
}
export function clearConnectionURL(name: string, storage?: PreferenceStorage) {
  const target = storage ?? localStorage
  target.setItem(
    KEY,
    JSON.stringify({
      version: 1,
      url: '',
      name: name.trim().slice(0, 40) || '持ち出し端末',
    }),
  )
}
