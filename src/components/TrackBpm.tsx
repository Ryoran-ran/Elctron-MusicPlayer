import '../styles/track-bpm.css'

export function TrackBpm({ value }: { value?: number | null }) {
  return value == null ? null : <span className="track-bpm">{value} BPM</span>
}
