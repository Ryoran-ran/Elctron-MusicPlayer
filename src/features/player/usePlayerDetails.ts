import { useCallback, useState } from 'react'

export function usePlayerDetails(storageKey?: string) {
  const [open, setOpen] = useState(() => {
    if (!storageKey) return false
    try {
      return sessionStorage.getItem(storageKey) === 'true'
    } catch {
      return false
    }
  })
  const updateOpen = useCallback(
    (value: boolean) => {
      setOpen(value)
      if (!storageKey) return
      try {
        sessionStorage.setItem(storageKey, String(value))
      } catch {
        // The player still opens and closes when storage is unavailable.
      }
    },
    [storageKey],
  )
  return [open, updateOpen] as const
}
