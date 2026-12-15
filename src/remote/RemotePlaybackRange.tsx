import { useLayoutEffect, useState } from 'react'

export function useRangeAcknowledgement(
  value: number,
  context: string | null,
  tolerance: number,
) {
  const [request, setRequest] = useState<{
    value: number
    previousValue: number
    context: string | null
    accepted: boolean
  } | null>(null)
  const active = !!context && request?.context === context
  const confirmed =
    active &&
    request.accepted &&
    (value !== request.previousValue || value === request.value) &&
    Math.abs(value - request.value) <= tolerance

  useLayoutEffect(() => {
    if (!request) return
    const clear = () =>
      setRequest((current) => (current === request ? null : current))
    if (!active || confirmed) {
      clear()
      return
    }
    // The PC can acknowledge a command before publishing the updated value.
    if (request.accepted) {
      const timeout = setTimeout(clear, 1500)
      return () => clearTimeout(timeout)
    }
  }, [request, active, confirmed])

  const pending = active && !confirmed
  return {
    value: pending ? request.value : value,
    pending,
    clear: () => setRequest(null),
    begin(requestedValue: number) {
      const update = {
        value: requestedValue,
        previousValue: value,
        context,
        accepted: false,
      }
      setRequest(update)
      return (accepted: boolean) =>
        setRequest((current) => {
          if (current !== update) return current
          return accepted ? { ...update, accepted: true } : null
        })
    },
  }
}

export function CommitRange({
  label,
  value,
  max,
  step,
  disabled,
  onCommit,
}: {
  label: string
  value: number
  max: number
  step: number
  disabled: boolean
  onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState<number | null>(null)
  function commit(value: number) {
    onCommit(value)
    setDraft(null)
  }
  return (
    <input
      type="range"
      aria-label={label}
      min={0}
      max={max}
      step={step}
      value={draft ?? Math.min(value, max)}
      disabled={disabled}
      onChange={(event) => setDraft(Number(event.target.value))}
      onPointerUp={(event) => commit(Number(event.currentTarget.value))}
      onPointerCancel={() => setDraft(null)}
      onBlur={() => setDraft(null)}
      onKeyUp={(event) => {
        if (
          [
            'ArrowLeft',
            'ArrowRight',
            'ArrowUp',
            'ArrowDown',
            'Home',
            'End',
          ].includes(event.key)
        )
          commit(Number(event.currentTarget.value))
      }}
    />
  )
}
