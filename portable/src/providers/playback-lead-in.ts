// WebKit can drop the first decoded samples at MediaElementAudioSourceNode.
// Put the silence in the playback asset so it passes through the same decoder.
const LEAD_IN_SECONDS = 0.1
const MAX_WAV_HEADER_BYTES = 256 * 1024
const MAX_COMPRESSED_BYTES = 16 * 1024 * 1024
const MAX_DECODE_SECONDS = 300
const DECODE_RATE = 44100

export interface PlaybackLeadIn {
  blob: Blob
  seconds: number
}

async function padWave(blob: Blob): Promise<PlaybackLeadIn | null> {
  const view = new DataView(
    await blob.slice(0, MAX_WAV_HEADER_BYTES).arrayBuffer(),
  )
  if (
    view.byteLength < 12 ||
    view.getUint32(0) !== 0x52494646 || // RIFF
    view.getUint32(8) !== 0x57415645 // WAVE
  )
    return null

  const riffSize = view.getUint32(4, true)
  if (riffSize + 8 > blob.size) return null
  let rate = 0
  let align = 0
  let bits = 0
  for (let offset = 12; offset + 8 <= view.byteLength;) {
    const chunk = view.getUint32(offset)
    const size = view.getUint32(offset + 4, true)
    const start = offset + 8
    if (start + size > riffSize + 8) return null
    if (chunk === 0x666d7420 && size >= 16 && start + 16 <= view.byteLength) {
      if (view.getUint16(start, true) !== 1) return null // Integer PCM
      rate = view.getUint32(start + 4, true)
      align = view.getUint16(start + 12, true)
      bits = view.getUint16(start + 14, true)
    }
    if (chunk === 0x64617461 && rate && align && size >= align) {
      if (rate > 384000 || align > 32 || ![8, 16, 24, 32].includes(bits))
        return null
      // Keep the following RIFF chunks aligned even with odd-sized PCM frames.
      const frames = 2 * Math.round((rate * LEAD_IN_SECONDS) / 2)
      const silence = new Uint8Array(frames * align)
      if (bits === 8) silence.fill(128)
      if (riffSize + silence.length > 0xffffffff) return null
      view.setUint32(4, riffSize + silence.length, true)
      view.setUint32(offset + 4, size + silence.length, true)
      return {
        blob: new Blob(
          [view.buffer.slice(0, start), silence, blob.slice(start)],
          { type: 'audio/wav' },
        ),
        seconds: frames / rate,
      }
    }
    offset = start + size + (size & 1)
  }
  return null
}

async function readDuration(blob: Blob, signal: AbortSignal) {
  const audio = new Audio()
  const url = URL.createObjectURL(blob)
  let cancel = () => {}
  try {
    signal.throwIfAborted()
    return await new Promise<number>((resolve) => {
      const finish = (duration: number) => {
        clearTimeout(timer)
        resolve(duration)
      }
      cancel = () => finish(NaN)
      const timer = setTimeout(() => finish(NaN), 2000)
      signal.addEventListener('abort', cancel, { once: true })
      audio.preload = 'metadata'
      audio.onloadedmetadata = () => finish(audio.duration)
      audio.onerror = () => finish(NaN)
      audio.src = url
      audio.load()
    })
  } finally {
    signal.removeEventListener('abort', cancel)
    audio.onloadedmetadata = null
    audio.onerror = null
    audio.removeAttribute('src')
    audio.load()
    URL.revokeObjectURL(url)
  }
}

export async function preparePlaybackLeadIn(
  blob: Blob,
  signal: AbortSignal,
): Promise<PlaybackLeadIn | null> {
  try {
    if (blob.type === 'audio/wav') {
      const padded = await padWave(blob)
      if (padded) return padded
    }
    if (
      signal.aborted ||
      typeof OfflineAudioContext === 'undefined' ||
      blob.size > MAX_COMPRESSED_BYTES
    )
      return null
    const duration = await readDuration(blob, signal)
    if (
      !Number.isFinite(duration) ||
      duration <= 0 ||
      duration > MAX_DECODE_SECONDS
    )
      return null
    const decoder = new OfflineAudioContext(1, 1, DECODE_RATE)
    const bytes = await blob.arrayBuffer()
    signal.throwIfAborted()
    const audio = await decoder.decodeAudioData(bytes)
    signal.throwIfAborted()
    const channels = audio.numberOfChannels
    if (channels > 2 || audio.duration > MAX_DECODE_SECONDS + 0.1) return null

    const leadFrames = Math.round(audio.sampleRate * LEAD_IN_SECONDS)
    const frames = audio.length + leadFrames
    const align = channels * 2
    const pcm = new ArrayBuffer(44 + frames * align)
    const header = new DataView(pcm)
    header.setUint32(0, 0x52494646) // RIFF
    header.setUint32(4, pcm.byteLength - 8, true)
    header.setUint32(8, 0x57415645) // WAVE
    header.setUint32(12, 0x666d7420) // fmt
    header.setUint32(16, 16, true)
    header.setUint16(20, 1, true)
    header.setUint16(22, channels, true)
    header.setUint32(24, audio.sampleRate, true)
    header.setUint32(28, audio.sampleRate * align, true)
    header.setUint16(32, align, true)
    header.setUint16(34, 16, true)
    header.setUint32(36, 0x64617461) // data
    header.setUint32(40, frames * align, true)
    for (let channel = 0; channel < channels; channel++) {
      const samples = audio.getChannelData(channel)
      for (let i = 0; i < samples.length; i++) {
        const value = Math.max(-1, Math.min(1, samples[i]))
        header.setInt16(
          44 + (i + leadFrames) * align + channel * 2,
          Math.round(value * (value < 0 ? 32768 : 32767)),
          true,
        )
      }
    }
    return {
      blob: new Blob([pcm], { type: 'audio/wav' }),
      seconds: leadFrames / audio.sampleRate,
    }
  } catch {
    // Preserve playback when the browser cannot prepare an asset.
    return null
  }
}
