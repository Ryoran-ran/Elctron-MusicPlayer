import { z } from 'zod'
import { PORTABLE_MAX_BYTES } from './portable'
import {
  albumDetailsSchema,
  coverAdjustmentSchema,
  trackDetailsSchema,
} from './validation'

export const PORTABLE_ALBUM_MANIFEST = 'dance-music-album.json'
export const PORTABLE_ALBUM_MAX_TRACKS = 1000
export const PORTABLE_ALBUM_MAX_BYTES = 1024 ** 3
export const PORTABLE_ALBUM_MANIFEST_MAX_BYTES = 2 * 1024 ** 2
export const PORTABLE_ALBUM_TRANSFER_PATH = '/api/portable/album-transfer'
export const PORTABLE_ALBUM_LINK_PATH = '/api/portable/album-link'
export const PORTABLE_ALBUM_CHUNK_BYTES = 4 * 1024 ** 2

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const recovery = z
  .object({
    hostId: z.uuid(),
    albumId: id,
    tracks: z
      .array(z.object({ id, hash }))
      .min(1)
      .max(PORTABLE_ALBUM_MAX_TRACKS),
  })
  .refine(
    ({ tracks }) =>
      new Set(tracks.map((track) => track.id)).size === tracks.length,
  )
export type PortableAlbumRecovery = z.infer<typeof recovery>

export const portableAlbumOfferSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    trackCount: z.number().int().min(1).max(PORTABLE_ALBUM_MAX_TRACKS),
    bytes: z.number().int().min(1).max(PORTABLE_ALBUM_MAX_BYTES),
    recovery: recovery.optional(),
  })
  .strict()
  .refine(
    (offer) =>
      !offer.recovery || offer.recovery.tracks.length === offer.trackCount,
  )

export type PortableAlbumOffer = z.infer<typeof portableAlbumOfferSchema>
export type PortableAlbumReceipt = { imported: number; skipped: number }

const trackName = z.string().regex(/^track-[a-f0-9]{64}\.(mp3|m4a|wav)$/)

export const portableAlbumLinkRequestSchema = z.object({
  transferId: z.uuid(),
  title: z.string().min(1).max(200),
  allowContentMatch: z.boolean(),
  tracks: z
    .array(z.object({ name: trackName, hash }))
    .min(1)
    .max(PORTABLE_ALBUM_MAX_TRACKS),
})
export type PortableAlbumLinkRequest = z.infer<
  typeof portableAlbumLinkRequestSchema
>

export const portableAlbumLinkSchema = z.object({
  albumId: id,
  trackIds: z.array(id).min(1).max(PORTABLE_ALBUM_MAX_TRACKS),
  total: z.number().int().nonnegative(),
})
export type PortableAlbumLink = z.infer<typeof portableAlbumLinkSchema>

export const portableAlbumTransferSchema = z
  .object({
    format: z.literal('dance-music-portable-album'),
    version: z.literal(1),
    albumId: z.uuid(),
    recovery: recovery.optional(),
    album: albumDetailsSchema,
    cover: z
      .object({
        name: z.enum(['cover.jpg', 'cover.png', 'cover.webp']),
        hash,
        bytes: z
          .number()
          .int()
          .positive()
          .max(10 * 1024 ** 2),
        adjustment: coverAdjustmentSchema,
      })
      .nullable(),
    tracks: z
      .array(
        z.object({
          name: trackName,
          hash,
          bytes: z.number().int().positive().max(PORTABLE_MAX_BYTES),
          details: trackDetailsSchema,
        }),
      )
      .min(1)
      .max(PORTABLE_ALBUM_MAX_TRACKS),
  })
  .refine(
    ({ tracks }) =>
      new Set(tracks.map((track) => track.name)).size === tracks.length,
  )

export type PortableAlbumTransfer = z.infer<typeof portableAlbumTransferSchema>
