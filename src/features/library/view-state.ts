import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  type RefObject,
} from 'react'
import { z } from 'zod'

export const viewScroll = z.number().nonnegative()
export const viewId = z.number().int().positive().nullable()

export const desktopViewSchema = z.object({
  root: z.string(),
  tab: z.enum(['albums', 'groups', 'playlists']),
  albumPath: z.string().nullable(),
  groupId: viewId,
  playlistId: viewId,
  tags: z.array(z.string()),
  scroll: viewScroll,
  shelfScroll: viewScroll,
  groupScroll: viewScroll.optional(),
})

export const remoteViewSchema = z.object({
  tab: z.enum(['albums', 'groups', 'playlists']),
  album: z.string().nullable(),
  group: z.string().nullable(),
  groupFilter: z.string().nullable(),
  playlist: z.string().nullable(),
  query: z.string(),
  albumList: z
    .object({ top: viewScroll, query: z.string() })
    .nullable()
    .optional(),
  scroll: viewScroll,
})
export type LibraryViewEntity = 'album' | 'group' | 'playlist'

export function readViewState<T>(key: string, schema: z.ZodType<T>) {
  try {
    const result = schema.safeParse(
      JSON.parse(sessionStorage.getItem(key) ?? 'null'),
    )
    if (result.success) return result.data
  } catch {
    // The browser may block storage. The library still opens normally.
  }
  return null
}

function scrollContainer(element: HTMLElement | null) {
  return element && /^(auto|scroll)$/.test(getComputedStyle(element).overflowY)
    ? element
    : window
}

export function libraryScrollTop(element: HTMLElement | null) {
  const container = scrollContainer(element)
  return Math.max(
    0,
    container instanceof HTMLElement ? container.scrollTop : container.scrollY,
  )
}

export function scrollLibraryTo(element: HTMLElement | null, top: number) {
  scrollContainer(element).scrollTo({ top })
}

export function useSaveViewState(
  key: string,
  view: object | null,
  ref: RefObject<HTMLElement | null>,
) {
  const save = useEffectEvent(() => {
    if (!view) return
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify({ ...view, scroll: libraryScrollTop(ref.current) }),
      )
    } catch {
      // Navigation should continue when storage is unavailable.
    }
  })
  useEffect(() => {
    const onPageHide = () => save()
    window.addEventListener('pagehide', onPageHide)
    return () => window.removeEventListener('pagehide', onPageHide)
  }, [])
}

export function useRestoreViewScroll(
  ref: RefObject<HTMLElement | null>,
  scroll: number | null,
) {
  useLayoutEffect(() => {
    if (scroll !== null) scrollLibraryTo(ref.current, scroll)
  }, [ref, scroll])
}
