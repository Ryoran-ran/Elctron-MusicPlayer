import { trackTempoDisplay, type TempoUnit } from '../../shared/tempo'
import '../styles/track-bpm.css'

export function TrackBpm({
  value,
  unit,
  tags,
  speed = 100,
}: {
  value?: number | null
  unit: TempoUnit
  tags: readonly string[]
  speed?: number
}) {
  if (value == null) return null
  const tempo = trackTempoDisplay(value, unit, tags, speed)
  const label = tempo.unit.toUpperCase()
  const direction = speed > 100 ? 'faster' : speed < 100 ? 'slower' : undefined
  return (
    <span className="track-bpm" data-speed-adjusted={direction}>
      <span>
        {tempo.adjusted === undefined ? (
          `${tempo.original} ${label}`
        ) : (
          <>
            {`${tempo.original} → `}
            <span className="track-bpm-adjusted">{`${tempo.adjusted} ${label}`}</span>
          </>
        )}
      </span>
    </span>
  )
}
