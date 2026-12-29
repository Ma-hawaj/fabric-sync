import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BinaryBitmap,
  HybridBinarizer,
  NotFoundException,
  QRCodeEncoder,
  QRCodeDecoderErrorCorrectionLevel,
  RGBLuminanceSource,
} from '@zxing/library'
import { LabelReader } from './camera-reader'
import { code128Widths } from './code128'

const WIDTH = 480
const HEIGHT = 320

/** A camera frame: white, with whatever `isDark` says is ink. */
function frame(isDark: (x: number, y: number) => boolean): BinaryBitmap {
  const pixels = new Uint8ClampedArray(WIDTH * HEIGHT)
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      pixels[y * WIDTH + x] = isDark(x, y) ? 0 : 255
    }
  }
  return new BinaryBitmap(
    new HybridBinarizer(new RGBLuminanceSource(pixels, WIDTH, HEIGHT)),
  )
}

function barcodeFrame(text: string) {
  const ink = code128Widths(text).flatMap((width, index) =>
    Array<boolean>(width * 2).fill(index % 2 === 0),
  )
  return frame((x, y) => y > 80 && y < 240 && (ink[x - 40] ?? false))
}

function qrFrame(text: string) {
  const matrix = QRCodeEncoder.encode(
    text,
    QRCodeDecoderErrorCorrectionLevel.M,
  ).getMatrix()
  const size = matrix.getWidth()
  return frame((x, y) => {
    const column = Math.floor((x - 100) / 6)
    const row = Math.floor((y - 80) / 6)
    return (
      column >= 0 &&
      row >= 0 &&
      column < size &&
      row < size &&
      matrix.get(column, row) === 1
    )
  })
}

afterEach(() => vi.restoreAllMocks())

describe('LabelReader', () => {
  it.each(['P04821937', 'CAP S'])('reads %s from a barcode or QR', (sku) => {
    const reader = new LabelReader()

    expect(reader.decode(barcodeFrame(sku)).getText()).toBe(sku)
    expect(reader.decode(qrFrame(sku)).getText()).toBe(sku)
  })

  it('asks for another frame, without logging, when there is no code', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const noise = frame((x, y) => (x * 7 + y * 13 + ((x * y) % 11)) % 5 < 2)

    for (const image of [frame(() => false), noise]) {
      expect(() => new LabelReader().decode(image)).toThrow(NotFoundException)
    }
    expect(warn).not.toHaveBeenCalled()
  })
})
