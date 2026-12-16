import { useId } from 'react'
import { TEMPO_UNITS, type TempoUnit } from '../../shared/tempo'
import '../styles/tempo-unit-setting.css'

export function TempoUnitSetting({
  value,
  disabled,
  onChange,
}: {
  value: TempoUnit
  disabled: boolean
  onChange: (unit: TempoUnit) => void
}) {
  const id = useId()
  return (
    <div className="tempo-unit-setting">
      <div className="tempo-unit-copy">
        <strong id={id}>テンポの単位</strong>
        <small id={`${id}-description`}>
          再生詳細と、タグ優先の曲一覧に適用します。換算できない曲はBPMで表示します。
        </small>
      </div>
      <div
        className="tempo-unit-options"
        role="radiogroup"
        aria-labelledby={id}
        aria-describedby={`${id}-description`}
      >
        {TEMPO_UNITS.map((unit) => (
          <label key={unit}>
            <input
              type="radio"
              name={id}
              checked={value === unit}
              disabled={disabled}
              onChange={() => onChange(unit)}
            />
            <span>
              {unit.toUpperCase()}
              <small>{unit === 'bpm' ? '拍/分' : '小節/分'}</small>
            </span>
          </label>
        ))}
      </div>
    </div>
  )
}
