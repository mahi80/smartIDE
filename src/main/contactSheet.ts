import { nativeImage } from 'electron'
import { CONTACT_SHEET_COLUMNS } from './answerCore'
import { sampleEvenly } from './screenMemoryCore'

const TILE_WIDTH = 960
const JPEG_QUALITY = 78
const MAX_TILES = 12

export interface ContactSheet {
  data: string
  width: number
  height: number
  count: number
}

interface Tile {
  bitmap: Buffer
  width: number
  height: number
}

/**
 * Stitches multiple screenshots (oldest first) into one grid image so providers
 * with a single image attachment still receive the full scroll history.
 */
export function buildContactSheet(frames: ReadonlyArray<{ data: string }>): ContactSheet | null {
  const list = sampleEvenly(
    frames.filter((frame) => frame?.data),
    MAX_TILES
  )
  if (list.length < 2) return null

  const tiles: Tile[] = []
  for (const frame of list) {
    let image: Electron.NativeImage
    try {
      image = nativeImage.createFromBuffer(Buffer.from(frame.data, 'base64'))
    } catch {
      continue
    }
    if (image.isEmpty()) continue
    const size = image.getSize()
    if (!size.width || !size.height) continue
    const resized = size.width > TILE_WIDTH ? image.resize({ width: TILE_WIDTH, quality: 'good' }) : image
    const finalSize = resized.getSize()
    const bitmap = resized.toBitmap()
    if (!finalSize.width || !finalSize.height) continue
    if (bitmap.length < finalSize.width * finalSize.height * 4) continue
    tiles.push({ bitmap, width: finalSize.width, height: finalSize.height })
  }
  if (tiles.length < 2) return null

  const cols = Math.min(CONTACT_SHEET_COLUMNS, tiles.length)
  const rows = Math.ceil(tiles.length / cols)
  const cellWidth = Math.max(...tiles.map((tile) => tile.width))
  const cellHeight = Math.max(...tiles.map((tile) => tile.height))
  const width = cols * cellWidth
  const height = rows * cellHeight
  const sheet = Buffer.alloc(width * height * 4, 0xff)

  tiles.forEach((tile, index) => {
    const col = index % cols
    const row = Math.floor(index / cols)
    const offsetX = col * cellWidth + Math.floor((cellWidth - tile.width) / 2)
    const offsetY = row * cellHeight + Math.floor((cellHeight - tile.height) / 2)
    const rowBytes = tile.width * 4
    for (let y = 0; y < tile.height; y += 1) {
      const sourceStart = y * rowBytes
      const targetStart = ((offsetY + y) * width + offsetX) * 4
      tile.bitmap.copy(sheet, targetStart, sourceStart, sourceStart + rowBytes)
    }
  })

  const image = nativeImage.createFromBitmap(sheet, { width, height })
  if (image.isEmpty()) return null
  const jpeg = image.toJPEG(JPEG_QUALITY)
  if (!jpeg.length) return null
  return { data: jpeg.toString('base64'), width, height, count: tiles.length }
}
