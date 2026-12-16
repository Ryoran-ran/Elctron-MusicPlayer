import { z } from 'zod'
import {
  PLAYBACK_MODES,
  MIN_SPEED,
  MAX_SPEED,
  SPEED_STEP,
  MAX_PLAYBACK_DELAY,
  MAX_FADE_OUT_AFTER,
} from './playback'
import type { Album, LibrarySnapshot, Track } from './types'
import { danceStyleLabels } from './tags'
import { TEMPO_UNITS } from './tempo'

export const REMOTE_NEXT_PLAYBACK_QUERY = 'nextPlayback'
export const REMOTE_PRESERVE_PITCH_QUERY = 'preservePitch'
export const REMOTE_MAX_SPEED_QUERY = 'maxSpeed'
export const LEGACY_MAX_SPEED = 150
const playbackQuery = `${REMOTE_NEXT_PLAYBACK_QUERY}=1&${REMOTE_PRESERVE_PITCH_QUERY}=1&${REMOTE_MAX_SPEED_QUERY}=1`
export const REMOTE_STATE_PATH = `/api/state?${playbackQuery}`
export const REMOTE_EVENTS_PATH = `/api/events?${playbackQuery}`
export const REMOTE_TAG_PRIORITY_EVENT = 'tag-priority'

export type RemoteCertificateInfo =
  | { available: false }
  | {
      available: true
      canNativeShare: boolean
      name: string
      fingerprint: string
    }

export interface RemoteStatus {
  portableEnabled?: boolean
  portableConnections: { label: string; url: string; qrCode: string }[]
  portableAddresses: { label: string; url: string }[]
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
  portableConnections: [],
  portableAddresses: [],
}

export const remoteSettingsSchema = z
  .object({
    mode: z.enum(PLAYBACK_MODES),
    preservePitch: z.boolean().optional(),
    selectOnly: z.boolean(),
    startDelay: z.number().int().min(0).max(MAX_PLAYBACK_DELAY),
    trackGap: z.number().int().min(0).max(MAX_PLAYBACK_DELAY),
    startDelayEnabled: z.boolean(),
    trackGapEnabled: z.boolean(),
    fadeOutEnabled: z.boolean(),
    fadeOutAfter: z.number().int().min(1).max(MAX_FADE_OUT_AFTER),
  })
  .strict()
export type RemoteSettings = z.infer<typeof remoteSettingsSchema>

export const remotePlaybackSchema = z
  .object({
    ready: z.boolean(),
    trackId: z.number().int().positive().nullable(),
    queueEntryId: z.uuid().nullable(),
    playing: z.boolean(),
    position: z.number().finite().nonnegative(),
    duration: z.number().finite().nonnegative(),
    speed: z.number().min(MIN_SPEED).max(MAX_SPEED),
    maxSpeed: z.number().int().min(MIN_SPEED).max(MAX_SPEED).optional(),
    volume: z.number().min(0).max(1),
    muted: z.boolean(),
    mode: z.enum(PLAYBACK_MODES),
    canPrevious: z.boolean(),
    canNext: z.boolean(),
    selectOnly: z.boolean(),
    settings: remoteSettingsSchema,
    waiting: z.number().int().nonnegative().nullable(),
    fading: z.boolean(),
    // Optional for compatibility with playback snapshots from older hosts.
    fadeRemaining: z
      .number()
      .int()
      .min(0)
      .max(MAX_FADE_OUT_AFTER)
      .nullable()
      .optional(),
    reservation: z
      .object({
        trackId: z.number().int().positive(),
        kind: z.enum(['next', 'final']),
      })
      .nullable(),
    // null means stop after the selected track; absent means a host did not report it.
    nextPlayback: z
      .object({ trackId: z.number().int().positive(), final: z.boolean() })
      .nullable()
      .optional(),
  })
  .strict()
export type RemotePlayback = z.infer<typeof remotePlaybackSchema>
const trackId = z.number().int().positive().safe()
const albumTempoRange = z
  .strictObject({
    unit: z.enum(TEMPO_UNITS),
    min: z.number().positive().optional(),
    max: z.number().positive().optional(),
  })
  .refine(({ min, max }) =>
    min === undefined ? max !== undefined : max === undefined || min <= max,
  )

export const remoteCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('toggle') }).strict(),
  z.object({ type: z.literal('stop') }).strict(),
  z.object({ type: z.literal('startNow') }).strict(),
  z
    .object({
      type: z.literal('seekBy'),
      direction: z.union([z.literal(-1), z.literal(1)]),
    })
    .strict(),
  z
    .object({
      type: z.literal('step'),
      direction: z.union([z.literal(-1), z.literal(1)]),
    })
    .strict(),
  z
    .object({
      type: z.enum(['playTrack', 'selectTrack']),
      trackId,
      albumFilter: z
        .union([
          z.strictObject({
            style: z.enum(danceStyleLabels),
            query: z.string().max(1000),
            tempo: albumTempoRange.optional(),
          }),
          z
            .strictObject({
              styles: z
                .array(z.enum(danceStyleLabels))
                .max(danceStyleLabels.length),
              query: z.string().max(1000),
              tempo: albumTempoRange.optional(),
            })
            .refine(
              ({ styles, tempo }) => styles.length > 0 || tempo !== undefined,
            ),
        ])
        .optional(),
    })
    .strict(),
  z.object({ type: z.literal('playQueue'), entryId: z.uuid() }).strict(),
  z.object({ type: z.literal('selectQueue'), entryId: z.uuid() }).strict(),
  z
    .object({
      type: z.literal('moveQueue'),
      entryId: z.uuid(),
      direction: z.union([z.literal(-1), z.literal(1)]),
    })
    .strict(),
  z
    .object({
      type: z.literal('removeQueue'),
      entryId: z.uuid(),
      stopCurrent: z.boolean(),
    })
    .strict(),
  z.object({ type: z.literal('clearQueue') }).strict(),
  z
    .object({
      type: z.literal('reorderQueue'),
      entryId: z.uuid(),
      targetId: z.uuid(),
      edge: z.enum(['before', 'after']),
    })
    .strict(),
  z
    .object({
      type: z.literal('playPlaylist'),
      playlistId: trackId,
      entryId: z.uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal('selectPlaylist'),
      playlistId: trackId,
      entryId: z.uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal('speed'),
      value: z
        .number()
        .int()
        .min(MIN_SPEED)
        .max(MAX_SPEED)
        .multipleOf(SPEED_STEP),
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
  z
    .object({ type: z.literal('settings'), value: remoteSettingsSchema })
    .strict(),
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

type RemoteTrack = Pick<
  Track,
  'id' | 'title' | 'artist' | 'duration' | 'bpm' | 'missing' | 'tags'
> &
  Partial<Pick<Track, 'memo' | 'trackNumber'>>

export type RemoteLibrary = Pick<
  LibrarySnapshot,
  'queue' | 'playlists' | 'groups' | 'portableTrackLinks'
> & {
  supportsTempoFilter?: true
  albums: (Pick<
    Album,
    'id' | 'title' | 'artist' | 'tags' | 'coverAdjustment'
  > & {
    coverUrl: string | null
    memo?: string
    tracks: RemoteTrack[]
  })[]
}

// A browser receives display data and IDs, never filesystem paths or the media token.
export function remoteLibrary(
  snapshot: LibrarySnapshot,
  version: (value: string) => string,
): RemoteLibrary {
  return {
    supportsTempoFilter: true,
    albums: snapshot.albums.map((album) => ({
      id: album.id,
      title: album.title,
      artist: album.artist,
      memo: album.memo,
      tags: album.tags,
      coverUrl: album.coverPath
        ? `/api/cover/${album.id}?v=${version(album.coverPath)}`
        : null,
      coverAdjustment: album.coverAdjustment,
      tracks: album.tracks.map((track) => ({
        id: track.id,
        title: track.title,
        artist: track.artist,
        memo: track.memo,
        trackNumber: track.trackNumber,
        duration: track.duration,
        ...(track.bpm === undefined ? {} : { bpm: track.bpm }),
        missing: track.missing,
        tags: track.tags,
      })),
    })),
    queue: snapshot.queue,
    playlists: snapshot.playlists,
    groups: snapshot.groups,
    ...(snapshot.portableTrackLinks?.length
      ? { portableTrackLinks: snapshot.portableTrackLinks }
      : {}),
  }
}
