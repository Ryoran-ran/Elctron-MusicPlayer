import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath, URL } from 'node:url'
import sharp from 'sharp'

// Keep the editable SVG as the source for the Dock, favicon and home-screen icon.
const source = await readFile(
  new URL('../resources/app-icon.svg', import.meta.url),
)
const output = new URL('../public/assets/', import.meta.url)
await mkdir(output, { recursive: true })
await Promise.all(
  [32, 180, 192, 512, 1024].map(async (size) => {
    const image = sharp(source).resize(size, size)
    if (size === 180) image.flatten({ background: '#6d5bd0' })
    await image
      .png()
      .toFile(fileURLToPath(new URL(`app-icon-${size}.png`, output)))
  }),
)
console.log('Created app icons in public/assets/')
