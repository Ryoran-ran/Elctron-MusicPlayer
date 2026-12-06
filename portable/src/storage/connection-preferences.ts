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
  registrationUrl?: string
}
export function connectionBase(input: string): string | null {
  try {
    return parsePortableConnection(normalizePortableRegistration(input)).base
  } catch {
    return null
  }
}
function registrationURL(input: string): string | undefined {
  try {
    return input.length <= 4096 &&
      parsePortableConnection(normalizePortableRegistration(input)).invitation
      ? input.trim()
      : undefined
  } catch {
    return undefined
  }
}
export function readConnectionPreferences(
  storage?: PreferenceStorage,
): ConnectionPreferences | null {
  try {
    const value = JSON.parse((storage ?? localStorage).getItem(KEY) ?? 'null')
    if (!(
      value?.version === 1 &&
      typeof value.url === 'string' &&
      value.url.length <= 4096 &&
      (!value.url || connectionBase(value.url)) &&
      typeof value.name === 'string' &&
      value.name.length <= 40
    ))
      return null
    const registration =
      (typeof value.registrationUrl === 'string' &&
      connectionBase(value.registrationUrl) === connectionBase(value.url)
        ? registrationURL(value.registrationUrl)
        : undefined) ?? registrationURL(value.url)
    return {
      version: 1,
      url: value.url,
      name: value.name,
      ...(registration ? { registrationUrl: registration } : {}),
    }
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
  const nextURL =
    url.length <= 4096 && connectionBase(url)
      ? url.trim()
      : (previous?.url ?? '')
  const registration =
    registrationURL(nextURL) ??
    (connectionBase(nextURL) === connectionBase(previous?.url ?? '')
      ? previous?.registrationUrl
      : undefined)
  const value: ConnectionPreferences = {
    version: 1,
    url: nextURL,
    name: name.trim().slice(0, 40) || previous?.name || '持ち出し端末',
    ...(registration ? { registrationUrl: registration } : {}),
  }
  target.setItem(KEY, JSON.stringify(value))
  return value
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
