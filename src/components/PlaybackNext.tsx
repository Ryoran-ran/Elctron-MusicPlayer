import './playback-next.css'

export function PlaybackNext({
  next,
  id,
}: {
  next: { title: string; final: boolean } | null
  id?: string
}) {
  const message = next
    ? `${next.final ? '最後に再生' : '次に再生'}：${next.title}`
    : 'この曲で停止'
  return (
    <span className="playback-next" id={id} title={message}>
      {message}
    </span>
  )
}
