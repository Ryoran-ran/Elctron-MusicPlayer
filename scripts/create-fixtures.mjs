import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

// Original synthesized sine tones only. No third-party recordings or artwork.
const root = path.resolve(process.argv[2] || '.test-data/library')
function wav(frequency, seconds) {
  const rate = 22050
  const count = rate * seconds
  const buffer = Buffer.alloc(44 + count * 2)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(buffer.length - 8, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24)
  buffer.writeUInt32LE(rate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(count * 2, 40)
  for (let i = 0; i < count; i++) {
    const fade = Math.min(1, i / 1000, (count - i) / 1000)
    buffer.writeInt16LE(
      Math.round(Math.sin((i / rate) * frequency * Math.PI * 2) * 800 * fade),
      44 + i * 2,
    )
  }
  return buffer
}
const albums = [
  '01 Waltz Practice',
  'Latin/02 Rumba Practice',
  'Standard/03 Tango Practice',
]
for (const [index, album] of albums.entries()) {
  const folder = path.join(root, album)
  await mkdir(folder, { recursive: true })
  await writeFile(
    path.join(folder, '01 Original tone.wav'),
    wav(220 + index * 110, 12),
  )
  await writeFile(
    path.join(folder, '02 Short tone.wav'),
    wav(330 + index * 110, 2),
  )
}
console.log(`合成テスト音源（3枚・6曲）を作成: ${root}`)
