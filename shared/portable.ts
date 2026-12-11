import { z } from 'zod'
import { bpmSchema, coverAdjustmentSchema } from './validation'

// Phase 1 deliberately transfers one bounded file at a time.
export const PORTABLE_MAX_BYTES = 128 * 1024 * 1024
export const PORTABLE_APP_URL =
  'https://ryoran-ran.github.io/Elctron-MusicPlayer/'
export const PORTABLE_ORIGINS = [
  'https://ryoran-ran.github.io',
  'http://localhost:4174',
  'http://127.0.0.1:4174',
  'https://localhost:4174',
  'https://127.0.0.1:4174',
] as const

export const portableAudioSchema = z.object({
  hostId: z.uuid(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive().max(PORTABLE_MAX_BYTES),
  mime: z.enum(['audio/mpeg', 'audio/mp4', 'audio/wav']),
  album: z.object({
    id: z.number().int().positive(),
    title: z.string().max(1000),
    artist: z.string().max(1000),
    memo: z.string().max(10000),
    tags: z.array(z.string().max(100)).max(100),
    coverAdjustment: coverAdjustmentSchema,
  }),
  track: z.object({
    id: z.number().int().positive(),
    title: z.string().max(1000),
    artist: z.string().max(1000),
    memo: z.string().max(10000),
    tags: z.array(z.string().max(100)).max(100),
    duration: z.number().finite().nonnegative().nullable(),
    bpm: bpmSchema,
    trackNumber: z.number().int().nonnegative(),
  }),
})
export type PortableAudio = z.infer<typeof portableAudioSchema>

export function parsePortableConnection(input: string) {
  const url = new URL(input.trim())
  const host = url.hostname
  const octets = host.split('.').map(Number)
  const ipv4 =
    /^\d+\.\d+\.\d+\.\d+$/.test(host) && octets.every((n) => n >= 0 && n <= 255)
  const local =
    host === 'localhost' ||
    (ipv4 &&
      (octets[0] === 127 ||
        octets[0] === 10 ||
        (octets[0] === 192 && octets[1] === 168) ||
        (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
        (octets[0] === 169 && octets[1] === 254)))
  if (
    !local ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search
  )
    throw new Error(
      'PCの接続画面からコピーした、同じLAN内の接続用URLを入力してください。',
    )
  const invitation = new URLSearchParams(url.hash.slice(1)).get('pair')
  if (invitation !== null && !/^[a-f0-9]{64}$/.test(invitation))
    throw new Error('初回登録用URLが正しくありません。')
  return { base: url.origin, invitation }
}

// The one-time invitation stays in the fragment, so it is not sent to Pages.
// Device credentials are never included in this URL.
export function portableLaunchUrl(connection: string) {
  const { base, invitation } = parsePortableConnection(connection)
  const url = new URL(PORTABLE_APP_URL)
  url.hash = new URLSearchParams({
    pc: `${base}/${invitation ? `#pair=${invitation}` : ''}`,
  }).toString()
  return url.href
}

export function readPortableLaunch(hash: string) {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  if (!params.has('pc')) return null
  if (
    [...params.keys()].some((key) => key !== 'pc') ||
    params.getAll('pc').length !== 1
  )
    throw new Error(
      '接続用QRコードが正しくありません。PCで表示し直してください。',
    )
  const { base, invitation } = parsePortableConnection(params.get('pc')!)
  return `${base}/${invitation ? `#pair=${invitation}` : ''}`
}

// Accept either the PC's LAN link or the official PWA QR wrapper. Never
// navigate to a scanned URL or trust a connection embedded by another site.
export function normalizePortableRegistration(input: string): string {
  try {
    if (input.length > 8192) throw new Error('oversized')
    const url = new URL(input.trim())
    const app = new URL(PORTABLE_APP_URL)
    if (
      url.origin === app.origin &&
      url.pathname === app.pathname &&
      !url.search &&
      !url.username &&
      !url.password
    ) {
      const connection = readPortableLaunch(url.hash)
      if (!connection) throw new Error('missing connection')
      return connection
    }
    const params = new URLSearchParams(url.hash.slice(1))
    if (
      [...params.keys()].some((key) => key !== 'pair') ||
      params.getAll('pair').length > 1
    )
      throw new Error('invalid fragment')
    const { base, invitation } = parsePortableConnection(input)
    return `${base}/${invitation ? `#pair=${invitation}` : ''}`
  } catch {
    throw new Error(
      'PCの「端末接続」で表示した接続用QRコード、または初回登録用URLを使用してください。',
    )
  }
}
