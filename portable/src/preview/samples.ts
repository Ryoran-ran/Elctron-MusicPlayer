import { DEFAULT_COVER_ADJUSTMENT } from '../../../shared/cover'
import {
  digest,
  getSetting,
  openLibrary,
  PREVIEW_SAMPLE_KEY_PREFIX,
  type SavedTrack,
} from '../storage/library'

const MARKER = 'previewSamplesV1'
const HOST = '00000000-0000-4000-8000-000000000001'
const DURATION = 30
const RATE = 16000
const albums = [
  {
    title: 'サンプル・スタンダード',
    color: '#6d5bd0',
    label: 'STANDARD',
    songs: [
      { title: '01 ワルツ', bpm: 90, beats: 3, note: 261.63, tag: 'ワルツ' },
      { title: '02 タンゴ', bpm: 128, beats: 4, note: 293.66, tag: 'タンゴ' },
      {
        title: '03 スローフォックス',
        bpm: 112,
        beats: 4,
        note: 329.63,
        tag: 'スローフォックス',
      },
    ],
  },
  {
    title: 'サンプル・ラテン',
    color: '#32877e',
    label: 'LATIN',
    songs: [
      { title: '01 ルンバ', bpm: 100, beats: 4, note: 349.23, tag: 'ルンバ' },
      {
        title: '02 チャチャチャ',
        bpm: 120,
        beats: 4,
        note: 392,
        tag: 'チャチャチャ',
      },
      { title: '03 ジャイブ', bpm: 160, beats: 4, note: 440, tag: 'ジャイブ' },
    ],
  },
] as const

// Original synthesized rhythm tones: no external downloads or recorded music.
function rhythm(bpm: number, beats: number, note: number) {
  const bytes = new ArrayBuffer(44 + RATE * DURATION * 2)
  const data = new DataView(bytes)
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++)
      data.setUint8(offset + i, value.charCodeAt(i))
  }
  text(0, 'RIFF')
  data.setUint32(4, bytes.byteLength - 8, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  data.setUint32(16, 16, true)
  data.setUint16(20, 1, true)
  data.setUint16(22, 1, true)
  data.setUint32(24, RATE, true)
  data.setUint32(28, RATE * 2, true)
  data.setUint16(32, 2, true)
  data.setUint16(34, 16, true)
  text(36, 'data')
  data.setUint32(40, bytes.byteLength - 44, true)
  const notes = [1, 1.25, 1.5, 2]
  for (let i = 0; i < RATE * DURATION; i++) {
    const t = i / RATE
    const beat = (t * bpm) / 60
    const phase = beat % 1
    const pitch = note * notes[Math.floor(beat / beats) % notes.length]
    const melody =
      Math.sin(2 * Math.PI * pitch * t) * Math.exp(-phase * 5) * 0.12
    const pulse =
      Math.sin(2 * Math.PI * (Math.floor(beat) % beats ? 110 : 75) * t) *
      Math.exp(-phase * 25) *
      0.08
    const edge = Math.min(1, t / 0.02, (DURATION - t) / 0.08)
    data.setInt16(44 + i * 2, Math.round((melody + pulse) * edge * 32767), true)
  }
  return new Blob([bytes], { type: 'audio/wav' })
}

export async function seedPreviewSamples(): Promise<number> {
  if (
    document.documentElement.dataset.portablePreview !== 'true' ||
    (await getSetting(MARKER)) === 1
  )
    return 0
  const samples: { track: SavedTrack; blob: Blob }[] = []
  for (const [albumIndex, album] of albums.entries()) {
    const cover = new Blob(
      [
        `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" rx="28" fill="${album.color}"/><circle cx="256" cy="215" r="116" fill="none" stroke="white" stroke-opacity=".8" stroke-width="8"/><circle cx="256" cy="215" r="22" fill="white"/><path d="M190 166a82 82 0 0 0-16 49m148 48a82 82 0 0 0 16-48" fill="none" stroke="white" stroke-width="8" stroke-linecap="round"/><text x="256" y="405" text-anchor="middle" fill="white" font-family="sans-serif" font-size="32" letter-spacing="4">${album.label}</text><text x="256" y="450" text-anchor="middle" fill="white" font-family="sans-serif" font-size="18">SAMPLE AUDIO</text></svg>`,
      ],
      { type: 'image/svg+xml' },
    )
    for (const [index, song] of album.songs.entries()) {
      const id = albumIndex * 3 + index + 1
      const blob = rhythm(song.bpm, song.beats, song.note)
      const hash = await digest(blob)
      samples.push({
        blob,
        track: {
          key: `${PREVIEW_SAMPLE_KEY_PREFIX}${id}`,
          hash,
          bytes: blob.size,
          mime: 'audio/wav',
          title: song.title,
          album: album.title,
          savedAt: new Date().toISOString(),
          albumTrackCount: album.songs.length,
          cover,
          metadata: {
            hostId: HOST,
            hash,
            bytes: blob.size,
            mime: 'audio/wav',
            album: {
              id: albumIndex + 1,
              title: album.title,
              artist: '再生確認用サンプル',
              memo: 'アプリ内で生成した30秒のリズム音源です。',
              tags: ['サンプル'],
              coverAdjustment: DEFAULT_COVER_ADJUSTMENT,
            },
            track: {
              id,
              title: song.title,
              artist: '再生確認用サンプル',
              memo: `${song.bpm} BPM · ${song.beats}拍子のテスト音源`,
              duration: DURATION,
              bpm: song.bpm,
              trackNumber: index + 1,
              tags: ['サンプル', song.tag],
            },
          },
        },
      })
    }
  }
  const db = await openLibrary()
  const tx = db.transaction(['tracks', 'media', 'settings'], 'readwrite')
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () =>
      reject(tx.error ?? new Error('サンプル音源の保存を中止しました。'))
    tx.onerror = () => reject(tx.error)
  })
  let added = 0
  const marker = tx.objectStore('settings').get(MARKER)
  marker.onsuccess = () => {
    if (marker.result?.value === 1) return
    for (const { track, blob } of samples) {
      const existing = tx.objectStore('tracks').get(track.key)
      existing.onsuccess = () => {
        if (existing.result) return
        tx.objectStore('media').put({ hash: track.hash, blob })
        tx.objectStore('tracks').put(track)
        added++
      }
    }
    tx.objectStore('settings').put({ key: MARKER, value: 1 })
  }
  await done
  return added
}
