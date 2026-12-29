import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { beforeAll, describe, expect, it } from 'vitest'
import { QRCodeWriter, BarcodeFormat } from '@zxing/library'
import { prepareZXingModule } from 'zxing-wasm/reader'
import { readCode, sharpen } from './camera-reader'
import { code128Widths } from './code128'

const WIDTH = 480
const HEIGHT = 320

beforeAll(() => {
  // There is no server to fetch the decoder from here.
  const path = createRequire(import.meta.url).resolve(
    'zxing-wasm/reader/zxing_reader.wasm',
  )
  prepareZXingModule({
    overrides: { wasmBinary: new Uint8Array(readFileSync(path)).buffer },
  })
})

/** A camera picture: light, with whatever `isDark` says is ink. */
function picture(isDark: (x: number, y: number) => boolean): ImageData {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4)
  for (let i = 0; i < WIDTH * HEIGHT; i += 1) {
    const value = isDark(i % WIDTH, Math.floor(i / WIDTH)) ? 20 : 235
    data.set([value, value, value, 255], i * 4)
  }
  return { data, width: WIDTH, height: HEIGHT, colorSpace: 'srgb' }
}

function barcode(text: string, sideways = false) {
  const ink = code128Widths(text).flatMap((width, index) =>
    Array<boolean>(width * 2).fill(index % 2 === 0),
  )
  return picture((x, y) => {
    const [along, across] = sideways ? [y, x] : [x, y]
    return across > 80 && across < 240 && (ink[along - 30] ?? false)
  })
}

function qrCode(text: string) {
  const matrix = new QRCodeWriter().encode(
    text,
    BarcodeFormat.QR_CODE,
    200,
    200,
    new Map(),
  )
  return picture((x, y) => {
    const [column, row] = [x - 100, y - 60]
    return (
      column >= 0 &&
      row >= 0 &&
      column < 200 &&
      row < 200 &&
      matrix.get(column, row)
    )
  })
}

describe('readCode', () => {
  it.each(['P04821937', 'CAP S'])(
    'reads %s from a barcode or QR',
    async (sku) => {
      expect(await readCode(barcode(sku))).toBe(sku)
      expect(await readCode(qrCode(sku))).toBe(sku)
    },
  )

  it('reads a label held sideways', async () => {
    expect(await readCode(barcode('CL-1', true))).toBe('CL-1')
  })

  it('finds nothing in a picture without a code', async () => {
    expect(await readCode(picture(() => false))).toBeNull()
    expect(
      await readCode(picture((x, y) => (x * 7 + y * 13) % 5 < 2)),
    ).toBeNull()
  })
})

describe('sharpen', () => {
  it('widens the difference across a smeared edge', () => {
    const image = picture(() => false)
    for (let i = 0; i < WIDTH * HEIGHT; i += 1) {
      const value = Math.min(160, Math.max(100, 100 + ((i % WIDTH) - 200) * 6))
      image.data.fill(value, i * 4, i * 4 + 3)
    }
    sharpen(image)
    const at = (x: number) => image.data[(100 * WIDTH + x) * 4]

    expect(at(209) - at(201)).toBeGreaterThan(48)
    // Flat areas stay as they were.
    expect(at(20)).toBe(100)
    expect(at(400)).toBe(160)
  })
})
