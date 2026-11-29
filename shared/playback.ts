export const SPEED_STEP = 5

export const PLAYBACK_MODES = [
  'single',
  'continuous',
  'repeat-track',
  'repeat-album',
] as const
export type PlaybackMode = (typeof PLAYBACK_MODES)[number]

// Only active tracks from the current album participate in automatic playback.
export function nextTrackAfterEnd<T extends { id: number; missing: boolean }>(
  tracks: readonly T[],
  currentId: number,
  mode: PlaybackMode,
): T | null {
  const index = tracks.findIndex((track) => track.id === currentId)
  if (index < 0 || mode === 'single') return null
  if (mode === 'repeat-track')
    return tracks[index].missing ? null : tracks[index]
  const candidates = tracks.slice(index + 1)
  if (mode === 'repeat-album') candidates.push(...tracks.slice(0, index + 1))
  return candidates.find((track) => !track.missing) ?? null
}

export function normalizeSpeed(value: number): number {
  return Math.max(
    50,
    Math.min(150, Math.round(value / SPEED_STEP) * SPEED_STEP),
  )
}
