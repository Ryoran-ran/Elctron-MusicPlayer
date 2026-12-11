import { ChevronDown, ListEnd, ListMusic, Repeat, Repeat1 } from 'lucide-react'
import type { PlaybackMode } from '../../shared/playback'

const modeIcons = {
  single: ListEnd,
  continuous: ListMusic,
  'repeat-track': Repeat1,
  'repeat-album': Repeat,
}

export function PlaybackModeSelect({
  className,
  ariaLabel = '再生モード',
  mode,
  labels,
  disabled,
  onChange,
}: {
  className: string
  ariaLabel?: string
  mode: PlaybackMode
  labels: Record<PlaybackMode, string>
  disabled?: boolean
  onChange: (mode: PlaybackMode) => void
}) {
  const Icon = modeIcons[mode]
  return (
    <label
      className={className}
      title={labels[mode]}
      data-looping={mode === 'repeat-track' || mode === 'repeat-album'}
    >
      <Icon size={17} aria-hidden="true" />
      <ChevronDown size={10} aria-hidden="true" />
      <select
        aria-label={ariaLabel}
        value={mode}
        disabled={disabled}
        onChange={(event) =>
          onChange(event.currentTarget.value as PlaybackMode)
        }
      >
        {Object.entries(labels).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  )
}
