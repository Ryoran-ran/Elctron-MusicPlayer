import { danceStyle, type DanceStyle } from './tags'
import { trackTempo, type TempoRange } from './tempo'

export type AlbumSearchValues = {
  query: string
  styles: DanceStyle[]
  tempo?: TempoRange
}

export type AlbumTrackFilter =
  AlbumSearchValues | { query: string; style: DanceStyle; tempo?: TempoRange }

export function matchesAlbumTrack(
  track: { title: string; tags: readonly string[]; bpm?: number | null },
  albumTitle: string,
  { query, tempo, ...filter }: AlbumTrackFilter,
) {
  const styles = 'styles' in filter ? filter.styles : [filter.style]
  if (
    styles.length &&
    !track.tags.some((tag) => {
      const style = danceStyle(tag)
      return style !== undefined && styles.includes(style)
    })
  )
    return false
  if (
    !track.title.normalize('NFKC').toLowerCase().includes(query) &&
    !albumTitle.normalize('NFKC').toLowerCase().includes(query)
  )
    return false
  if (!tempo) return true
  const value =
    track.bpm == null
      ? undefined
      : trackTempo(track.bpm, tempo.unit, track.tags)
  return (
    value !== undefined &&
    (tempo.min === undefined || value >= tempo.min) &&
    (tempo.max === undefined || value <= tempo.max)
  )
}
