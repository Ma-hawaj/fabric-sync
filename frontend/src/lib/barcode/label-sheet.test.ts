import { describe, expect, it } from 'vitest'
import { BitArray, Code128Reader } from '@zxing/library'
import { code128Svg, qrSvg } from './barcode-svg'
import { labelSheetHtml, repeatLabels } from './label-sheet'

/** Rebuild the bars from the drawn SVG path and decode them. */
function decodeSvg(svg: string): string {
  const width = Number(/viewBox="0 0 (\d+) 1"/.exec(svg)?.[1])
  const row = new BitArray(width * 2)
  for (const [, x, w] of svg.matchAll(/M(\d+) 0h(\d+)/g)) {
    row.setRange(Number(x) * 2, (Number(x) + Number(w)) * 2)
  }
  return new Code128Reader().decodeRow(0, row, new Map()).getText()
}

const label = { name: 'Gold Cufflinks', code: 'CL-1', detail: 'BHD 12.500' }

describe('barcode SVG', () => {
  it('draws bars a scanner reads back', () => {
    expect(decodeSvg(code128Svg('P04821937'))).toBe('P04821937')
    expect(decodeSvg(code128Svg('JC-100'))).toBe('JC-100')
  })

  it('draws a square QR code with a quiet zone', async () => {
    const svg = await qrSvg('TB-22')
    const [, w, h] = /viewBox="0 0 (\d+) (\d+)"/.exec(svg) ?? []
    // Version 1 is 21 modules, plus four either side.
    expect(Number(w)).toBe(29)
    expect(h).toBe(w)
  })
})

describe('labelSheetHtml', () => {
  it('prints one 50 × 25 mm label per page on a roll', async () => {
    const html = await labelSheetHtml(repeatLabels([label], 3), {
      layout: 'roll',
      symbology: 'code128',
    })
    expect(html).toContain('size: 50mm 25mm')
    expect(html.match(/class="page"/g)).toHaveLength(3)
    expect(html).toContain('Gold Cufflinks')
    expect(html).toContain('BHD 12.500')
  })

  it('fills A4 sheets 24 labels at a time', async () => {
    const html = await labelSheetHtml(repeatLabels([label], 30), {
      layout: 'sheet',
      symbology: 'code128',
    })
    expect(html).toContain('size: A4')
    expect(html.match(/class="page sheet"/g)).toHaveLength(2)
    expect(html.match(/class="label bars"/g)).toHaveLength(30)
  })

  it('escapes names so they cannot inject markup', async () => {
    const html = await labelSheetHtml(
      [{ name: '<img src=x onerror=alert(1)>', code: 'X1' }],
      { layout: 'roll', symbology: 'qr' },
    )
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img src=x')
  })

  it('repeats each label in order', () => {
    const other = { name: 'Buttons', code: 'TB-22' }
    expect(repeatLabels([label, other], 2).map((item) => item.code)).toEqual([
      'CL-1',
      'CL-1',
      'TB-22',
      'TB-22',
    ])
  })
})
