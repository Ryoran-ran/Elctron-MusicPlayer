import { formatTrackTempo, type TempoUnit } from '../../shared/tempo'
import '../styles/track-bpm.css'

export function TrackBpm({
  value,
  unit,
  tags,
}: {
  value?: number | null
  unit: TempoUnit
  tags: readonly string[]
}) {
  return value == null ? null : (
    <span className="track-bpm">
      <span>{formatTrackTempo(value, unit, tags)}</span>
    </span>
  )
}
