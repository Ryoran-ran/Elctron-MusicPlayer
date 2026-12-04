import { RotateCcw, RotateCw } from 'lucide-react'

export function SeekIcon({
  direction,
  size = 24,
}: {
  direction: -1 | 1
  size?: number
}) {
  const Icon = direction === -1 ? RotateCcw : RotateCw
  return (
    <Icon size={size} aria-hidden="true">
      <text
        x="12"
        y="16"
        textAnchor="middle"
        stroke="none"
        fill="currentColor"
        fontSize="10"
        fontWeight="600"
        fontFamily="sans-serif"
      >
        5
      </text>
    </Icon>
  )
}
