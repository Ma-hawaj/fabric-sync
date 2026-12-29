import { BrowserCodeReader } from '@zxing/browser'
import {
  BarcodeFormat,
  DecodeHintType,
  MultiFormatOneDReader,
  NotFoundException,
  QRCodeReader,
} from '@zxing/library'
import type { BinaryBitmap, Reader, Result } from '@zxing/library'

/** What our labels print, plus the codes manufacturers put on products. */
const LINEAR_FORMATS = [
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
]

/**
 * Reads one camera frame as a barcode, then as a QR code.
 *
 * Stands in for zxing's own `MultiFormatReader`, which logs a console warning
 * for every format it fails to find in every frame, and tries formats we never
 * use, which slows each frame and can misread one code as another.
 */
export class LabelReader implements Reader {
  private readonly hints = new Map<DecodeHintType, unknown>([
    [DecodeHintType.POSSIBLE_FORMATS, LINEAR_FORMATS],
  ])
  private readonly readers: Reader[] = [
    new MultiFormatOneDReader(this.hints),
    new QRCodeReader(),
  ]

  decode(image: BinaryBitmap): Result {
    for (const reader of this.readers) {
      try {
        return reader.decode(image, this.hints)
      } catch {
        // Not this kind of code. Most frames hold no readable code at all.
      }
    }
    // The one error the scan loop answers by trying the next frame.
    throw new NotFoundException()
  }

  reset() {
    for (const reader of this.readers) reader.reset()
  }
}

/** A camera reader for item labels, trying several frames a second. */
export function createCameraReader(): BrowserCodeReader {
  return new BrowserCodeReader(new LabelReader(), new Map(), {
    delayBetweenScanAttempts: 100,
  })
}
