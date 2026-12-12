export const PREVIEW_VIEWPORTS = {
  phone: { label: 'スマホ', width: 430, height: 800 },
  tablet: { label: 'タブレット', width: 820, height: 960 },
  desktop: { label: 'PC', width: 1280, height: 800 },
} as const
export type PreviewViewport = keyof typeof PREVIEW_VIEWPORTS
export type PreviewMode = 'standard' | 'empty'
export const EMPTY_PREVIEW_QUERY = '?preview=empty'
