export const MIN_SPEED = 50
export const MAX_SPEED = 250
export const SPEED_STEP = 5
export const SEEK_STEP_SECONDS = 5
export const MAX_PLAYBACK_DELAY = 120
export const MAX_FADE_OUT_AFTER = 7200
export const DEFAULT_FADE_OUT_AFTER = 120
export const FADE_OUT_SECONDS = 3
export const FADE_OUT_SETTLE_SECONDS = 0.5

export interface PlaybackTimingSettings {
  startDelay: number
  trackGap: number
  startDelayEnabled: boolean
  trackGapEnabled: boolean
}

export interface PlaybackSettings extends PlaybackTimingSettings {
  preservePitch: boolean
  selectOnly: boolean
  fadeOutEnabled: boolean
  fadeOutAfter: number
}

export function normalizeFadeOutAfter(value: number): number {
  return Number.isFinite(value)
    ? Math.max(1, Math.min(MAX_FADE_OUT_AFTER, Math.round(value)))
    : DEFAULT_FADE_OUT_AFTER
}

export function normalizePlaybackDelay(value: number): number {
  return Number.isFinite(value)
    ? Math.max(0, Math.min(MAX_PLAYBACK_DELAY, Math.round(value)))
    : 0
}

export const PLAYBACK_MODES = [
  'single',
  'continuous',
  'repeat-track',
  'repeat-album',
] as const
export type PlaybackMode = (typeof PLAYBACK_MODES)[number]

export function albumPlaybackTracks<T extends { id: number }>(
  tracks: readonly T[],
  trackIds?: ReadonlySet<number>,
): readonly T[] {
  return trackIds ? tracks.filter((track) => trackIds.has(track.id)) : tracks
}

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
    MIN_SPEED,
    Math.min(MAX_SPEED, Math.round(value / SPEED_STEP) * SPEED_STEP),
  )
}
