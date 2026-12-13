import { useRef, useState, type ChangeEvent } from 'react'

export function useTrackSelection() {
  const [ids, setIds] = useState<number[]>([])
  const anchor = useRef<number | null>(null)

  function change(
    id: number,
    event: ChangeEvent<HTMLInputElement>,
    visibleIds: readonly number[],
  ) {
    const checked = event.currentTarget.checked
    const shift = (event.nativeEvent as MouseEvent).shiftKey
    const start =
      anchor.current === null ? -1 : visibleIds.indexOf(anchor.current)
    const end = visibleIds.indexOf(id)
    const range =
      shift && start >= 0 && end >= 0
        ? visibleIds.slice(Math.min(start, end), Math.max(start, end) + 1)
        : [id]
    anchor.current = id
    setIds((previous) => {
      const selected = new Set(previous)
      for (const item of range) {
        if (checked) selected.add(item)
        else selected.delete(item)
      }
      return [...selected]
    })
  }

  function include(items: readonly number[]) {
    setIds((previous) => [...new Set([...previous, ...items])])
  }

  function clear() {
    anchor.current = null
    setIds([])
  }

  return { ids, change, include, clear }
}
