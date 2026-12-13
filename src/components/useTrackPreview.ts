import { useCallback, useEffect, useRef, useState } from 'react'

type Preview = { id: number; phase: 'loading' | 'ready' | 'playing' }

export function useTrackPreview(
  loadAudio: (id: number) => string | Promise<Blob>,
  playbackActive: boolean,
) {
  const audio = useRef<HTMLAudioElement>(null)
  const request = useRef<AbortController>(null)
  const objectUrl = useRef<string>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const release = useCallback(() => {
    request.current?.abort()
    request.current = null
    const element = audio.current
    if (element?.hasAttribute('src')) {
      element.pause()
      element.removeAttribute('src')
      element.load()
    }
    if (objectUrl.current) {
      URL.revokeObjectURL(objectUrl.current)
      objectUrl.current = null
    }
  }, [])

  const attachAudio = useCallback(
    (element: HTMLAudioElement | null) => {
      if (!element) return
      audio.current = element
      return () => {
        release()
        audio.current = null
      }
    },
    [release],
  )

  const stop = useCallback(() => {
    release()
    setPreview(null)
    setNotice(null)
  }, [release])

  useEffect(() => {
    if (playbackActive && request.current) stop()
  }, [playbackActive, stop])

  function onMediaError() {
    if (!audio.current?.error || !request.current) return
    stop()
    setNotice('この曲を試聴できませんでした。')
  }

  async function toggle(id: number, volume: number, muted: boolean) {
    const element = audio.current
    if (!element || playbackActive) return
    if (preview?.id === id && preview.phase !== 'ready') {
      stop()
      return
    }
    const ready = preview?.id === id && preview.phase === 'ready'
    if (!ready) release()
    const controller = new AbortController()
    request.current = controller
    setPreview({ id, phase: 'loading' })
    setNotice(null)
    try {
      if (!ready) {
        const source = loadAudio(id)
        if (typeof source === 'string') element.src = source
        else {
          const blob = await source
          if (controller.signal.aborted) return
          objectUrl.current = URL.createObjectURL(blob)
          element.src = objectUrl.current
        }
      }
      element.volume = volume
      element.muted = muted
      await element.play()
      if (!controller.signal.aborted) setPreview({ id, phase: 'playing' })
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        // Some browsers require a tap after the local audio has been loaded.
        setPreview({ id, phase: 'ready' })
        setNotice('もう一度再生ボタンを押すと試聴できます。')
      } else {
        stop()
        setNotice('この曲を試聴できませんでした。')
      }
    }
  }

  return { preview, notice, attachAudio, stop, onMediaError, toggle }
}
