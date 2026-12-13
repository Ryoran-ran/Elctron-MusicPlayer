import { trackDanceStyles, type DanceStyle } from './tags'

export const TEMPO_UNITS = ['bpm', 'mpm'] as const
export type TempoUnit = (typeof TEMPO_UNITS)[number]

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

const trackBeatsPerMeasure: Partial<Record<DanceStyle, number>> = {
  ...catalogBeatsPerMeasure,
  サンバ: 2,
  パソドブレ: 2,
}

export function formatTrackTempo(
  bpm: number,
  unit: TempoUnit,
  tags: readonly string[],
): string {
  if (unit === 'mpm') {
    const [first, ...others] = trackDanceStyles(tags)
    const beats = first && trackBeatsPerMeasure[first]
    if (beats && others.every((style) => trackBeatsPerMeasure[style] === beats))
      return `${Number((bpm / beats).toFixed(1))} MPM`
  }
  return `${bpm} BPM`
}
