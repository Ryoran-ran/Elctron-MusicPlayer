import { z } from 'zod'
import { PLAYBACK_MODES } from './playback'
import type { LibrarySnapshot } from './types'

export interface RemoteStatus {
  enabled: boolean
  controlled: boolean
  connected: boolean
  controllerId: string | null
  controllerName: string | null
  devices: {
    id: string
    name: string
    connected: boolean
    controlling: boolean
  }[]
  addresses: { label: string; url: string }[]
  connections: { label: string; url: string; qrCode: string }[]
}
export interface RemoteSession {
  device: { id: string; name: string }
  controller: { id: string; deviceId: string; name: string } | null
  controlId: string | null
  enabled: boolean
}
export const remoteDeviceNameSchema = z
  .string()
  .transform((value) => value.normalize('NFKC').trim().replace(/\s+/g, ' '))
  .pipe(
    z
      .string()
      .min(1)
      .max(40)
      .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  )
export const EMPTY_REMOTE_STATUS: RemoteStatus = {
  enabled: false,
  controlled: false,
  connected: false,
  controllerId: null,
  controllerName: null,
  devices: [],
  addresses: [],
  connections: [],
}

export const remotePlaybackSchema = z
  .object({
    ready: z.boolean(),
    trackId: z.number().int().positive().nullable(),
    playing: z.boolean(),
    position: z.number().finite().nonnegative(),
    duration: z.number().finite().nonnegative(),
    speed: z.number().min(50).max(150),
    volume: z.number().min(0).max(1),
    muted: z.boolean(),
    mode: z.enum(PLAYBACK_MODES),
    canPrevious: z.boolean(),
    canNext: z.boolean(),
    selectOnly: z.boolean(),
    waiting: z.number().int().nonnegative().nullable(),
    fading: z.boolean(),
    reservation: z
      .object({
        trackId: z.number().int().positive(),
        kind: z.enum(['next', 'final']),
      })
      .nullable(),
  })
  .strict()
export type RemotePlayback = z.infer<typeof remotePlaybackSchema>
const trackId = z.number().int().positive().safe()
export const remoteCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('toggle') }).strict(),
  z.object({ type: z.literal('stop') }).strict(),
  z.object({ type: z.literal('startNow') }).strict(),
  z
    .object({
      type: z.literal('step'),
      direction: z.union([z.literal(-1), z.literal(1)]),
    })
    .strict(),
  z.object({ type: z.literal('playTrack'), trackId }).strict(),
  z.object({ type: z.literal('selectTrack'), trackId }).strict(),
  z.object({ type: z.literal('playQueue'), entryId: z.uuid() }).strict(),
  z
    .object({
      type: z.literal('playPlaylist'),
      playlistId: trackId,
      entryId: z.uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal('speed'),
      value: z.number().int().min(50).max(150).multipleOf(5),
    })
    .strict(),
  z
    .object({
      type: z.literal('adjustSpeed'),
      direction: z.union([z.literal(-1), z.literal(1)]),
    })
    .strict(),
  z
    .object({ type: z.literal('volume'), value: z.number().min(0).max(1) })
    .strict(),
  z.object({ type: z.literal('muted'), value: z.boolean() }).strict(),
  z.object({ type: z.literal('mode'), value: z.enum(PLAYBACK_MODES) }).strict(),
  z
    .object({
      type: z.literal('seek'),
      seconds: z.number().finite().min(0).max(86400),
    })
    .strict(),
  z
    .object({
      type: z.literal('reserve'),
      trackId,
      kind: z.enum(['next', 'final']),
    })
    .strict(),
  z.object({ type: z.literal('cancelReservation') }).strict(),
])
export type RemoteCommand = z.infer<typeof remoteCommandSchema>
export interface RemoteRequest {
  id: string
  controllerId: string
  command: RemoteCommand
}
export interface RemoteResult {
  id: string
  error?: string
}

// A browser receives display data and IDs, never filesystem paths or the media token.
export function remoteLibrary(snapshot: LibrarySnapshot) {
  return {
    albums: snapshot.albums.map((album) => ({
      id: album.id,
      title: album.title,
      artist: album.artist,
      tags: album.tags,
      tracks: album.tracks.map((track) => ({
        id: track.id,
        title: track.title,
        artist: track.artist,
        duration: track.duration,
        missing: track.missing,
        tags: track.tags,
      })),
    })),
    queue: snapshot.queue,
    playlists: snapshot.playlists,
    groups: snapshot.groups,
  }
}
export type RemoteLibrary = ReturnType<typeof remoteLibrary>
