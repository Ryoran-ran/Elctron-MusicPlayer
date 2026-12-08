import { useEffect, useRef } from 'react'

/** Only animate overflowing titles; measuring does not run on playback ticks. */
export function ScrollingTrackTitle({
  title,
  as: Tag = 'h3',
}: {
  title: string
  as?: 'h3' | 'strong'
}) {
  const text = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const content = text.current
    if (!content?.parentElement) return
    const viewport = content.parentElement
    const measure = () => {
      const distance = Math.max(0, content.scrollWidth - viewport.clientWidth)
      viewport.style.setProperty('--title-scroll-distance', `${-distance}px`)
      viewport.style.setProperty(
        '--title-scroll-duration',
        `${Math.max(3, distance / 28 + 1)}s`,
      )
      viewport.dataset.overflow = String(distance > 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(content)
    return () => observer.disconnect()
  }, [title])

  return (
    <Tag className="remote-scrolling-title" title={title}>
      <span ref={text} key={title}>
        {title}
      </span>
    </Tag>
  )
}
