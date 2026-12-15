export function formatTime(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—'
  const value = Math.max(0, Math.floor(seconds))
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`
}
