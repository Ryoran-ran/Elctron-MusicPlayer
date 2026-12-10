export async function readAudioDuration(blob: Blob, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const audio = new Audio()
  const url = URL.createObjectURL(blob)
  let cancel = () => {}
  try {
    return await new Promise<number | null>((resolve) => {
      const finish = (duration: number | null) => {
        clearTimeout(timer)
        resolve(duration)
      }
      cancel = () => finish(null)
      const timer = setTimeout(cancel, 2000)
      signal?.addEventListener('abort', cancel, { once: true })
      const read = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0)
          finish(audio.duration)
      }
      audio.preload = 'metadata'
      audio.onloadedmetadata = read
      audio.ondurationchange = read
      audio.onerror = cancel
      audio.src = url
      audio.load()
    })
  } finally {
    cancel()
    signal?.removeEventListener('abort', cancel)
    audio.onloadedmetadata = null
    audio.ondurationchange = null
    audio.onerror = null
    audio.removeAttribute('src')
    URL.revokeObjectURL(url)
    audio.load()
  }
}
