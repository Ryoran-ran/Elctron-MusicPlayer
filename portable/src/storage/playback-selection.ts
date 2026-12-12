import { z } from 'zod'
import { readViewState } from '../../../src/features/library/view-state'

const storageKey = 'dance-portable-playback-selection-v1'
const selectionSchema = z.object({
  trackKey: z.string().min(1),
  entryId: z.string().nullable(),
  albumTrackKeys: z.array(z.string().min(1)).optional(),
})
export type StoredPlaybackSelection = z.infer<typeof selectionSchema>

export function readPlaybackSelection() {
  return readViewState(storageKey, selectionSchema)
}

export function savePlaybackSelection(
  selection: StoredPlaybackSelection | null,
) {
  try {
    if (selection) sessionStorage.setItem(storageKey, JSON.stringify(selection))
    else sessionStorage.removeItem(storageKey)
  } catch {
    // Storage may be unavailable. Playback must keep working.
  }
}
