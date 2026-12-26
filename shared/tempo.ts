import { trackDanceStyles, type DanceStyle } from './tags'

export const TEMPO_UNITS = ['bpm', 'mpm'] as const
export type TempoUnit = (typeof TEMPO_UNITS)[number]
export type TempoRange = { unit: TempoUnit; min?: number; max?: number }

export const catalogBeatsPerMeasure: Partial<Record<DanceStyle, number>> = {
  ワルツ: 3,
  // Preserve the quarter-note pulse used by the app's tango sample and imports.
  タンゴ: 4,
  ヴェニーズワルツ: 3,
  スローフォックス: 4,
  クイックステップ: 4,
  チャチャチャ: 4,
  ルンバ: 4,
  ジャイブ: 4,
}

export const trackBeatsPerMeasure: Partial<Record<DanceStyle, number>> = {
  ...catalogBeatsPerMeasure,
  サンバ: 2,
  パソドブレ: 2,
}

export function trackTempo(
  bpm: number,
  unit: TempoUnit,
  tags: readonly string[],
): number | undefined {
  if (unit === 'bpm') return bpm
  const [first, ...others] = trackDanceStyles(tags)
  const beats = first && trackBeatsPerMeasure[first]
  if (beats && others.every((style) => trackBeatsPerMeasure[style] === beats))
    return Number((bpm / beats).toFixed(1))
}

export function trackTempoDisplay(
  bpm: number,
  unit: TempoUnit,
  tags: readonly string[],
  speed = 100,
): { original: number; unit: TempoUnit; adjusted?: number } {
  const value = trackTempo(bpm, unit, tags)
  const displayUnit = value === undefined ? 'bpm' : unit
  const original = value ?? bpm
  if (speed === 100) return { original, unit: displayUnit }

  // Scale the source BPM before rounding so displayed MPM cannot compound rounding.
  const scaledBpm = bpm * (speed / 100)
  const adjusted = trackTempo(scaledBpm, displayUnit, tags) ?? scaledBpm
  return { original, unit: displayUnit, adjusted: Number(adjusted.toFixed(1)) }
}
