import { code128Widths } from './code128'

/** Code 128 needs ten modules of blank space either side to be read. */
const CODE128_QUIET = 10
/** QR needs four. */
const QR_QUIET = 4

/**
 * A Code 128 barcode as a standalone SVG. Its viewBox is measured in modules
 * and it stretches to whatever box it's given (`preserveAspectRatio="none"`),
 * so the label decides the printed size; only the width ratio between bars
 * matters to a scanner.
 */
export function code128Svg(text: string): string {
  const widths = code128Widths(text)
  const total = widths.reduce((sum, width) => sum + width, 0)
  let x = CODE128_QUIET
  const bars: string[] = []
  widths.forEach((width, index) => {
    if (index % 2 === 0) bars.push(`M${x} 0h${width}v1h-${width}z`)
    x += width
  })
  const viewWidth = total + CODE128_QUIET * 2
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewWidth} 1" preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="Barcode ${escapeXml(text)}"><path fill="#000" d="${bars.join('')}"/></svg>`
}

/**
 * A QR code as a standalone square SVG. The encoder is imported on demand,
 * like the camera scanner's decoder, so pages that never print a QR label
 * don't carry it.
 */
export async function qrSvg(text: string): Promise<string> {
  const { QRCodeWriter, BarcodeFormat, EncodeHintType } =
    await import('@zxing/library')
  const hints = new Map([[EncodeHintType.MARGIN, 0]])
  const matrix = new QRCodeWriter().encode(
    text,
    BarcodeFormat.QR_CODE,
    0,
    0,
    hints,
  )
  const size = matrix.getWidth()
  const cells: string[] = []
  for (let y = 0; y < matrix.getHeight(); y++) {
    for (let x = 0; x < size; x++) {
      if (matrix.get(x, y))
        cells.push(`M${x + QR_QUIET} ${y + QR_QUIET}h1v1h-1z`)
    }
  }
  const view = size + QR_QUIET * 2
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${view} ${view}" shape-rendering="crispEdges" role="img" aria-label="QR code ${escapeXml(text)}"><path fill="#000" d="${cells.join('')}"/></svg>`
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
