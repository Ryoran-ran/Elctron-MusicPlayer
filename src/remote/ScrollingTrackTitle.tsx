import { useEffect, useRef } from 'react'

/** Only animate overflowing titles; measuring does not run on playback ticks. */
export function ScrollingTrackTitle({ title }: { title: string }) {
  const viewport = useRef<HTMLHeadingElement>(null)
  const text = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const heading = viewport.current
    const content = text.current
    if (!heading || !content) return
    const measure = () => {
      const distance = Math.max(0, content.scrollWidth - heading.clientWidth)
      heading.style.setProperty('--title-scroll-distance', `${-distance}px`)
      heading.style.setProperty(
        '--title-scroll-duration',
        `${Math.max(6, distance / 28 + 3)}s`,
      )
      heading.dataset.overflow = String(distance > 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(heading)
    observer.observe(content)
    return () => observer.disconnect()
  }, [title])

  return (
    <h3 className="remote-scrolling-title" ref={viewport} title={title}>
      <span ref={text} key={title}>
        {title}
      </span>
    </h3>
  )
}
