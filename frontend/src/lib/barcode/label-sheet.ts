import { code128Svg, escapeXml, qrSvg } from './barcode-svg'

/** What one printed label says. `code` is what the barcode carries. */
export interface LabelContent {
  name: string
  code: string
  /** A short second line, such as the price. */
  detail?: string
}

/**
 * `roll`: one 50 × 25 mm label per page, for a thermal label printer.
 * `sheet`: A4 pages of 3 × 8 labels at 70 × 37 mm, a common sticker sheet.
 */
export type LabelLayout = 'roll' | 'sheet'

/** `code128` is read by every handheld scanner; `qr` only by 2D scanners and cameras. */
export type LabelSymbology = 'code128' | 'qr'

export interface LabelOptions {
  layout: LabelLayout
  symbology: LabelSymbology
}

export const LABEL_SIZES: Record<
  LabelLayout,
  { width: number; height: number }
> = {
  roll: { width: 50, height: 25 },
  sheet: { width: 70, height: 37 },
}

const SHEET_COLUMNS = 3
const SHEET_ROWS = 8

/** The barcode markup for one code, cached so copies don't re-encode it. */
async function symbols(
  codes: readonly string[],
  symbology: LabelSymbology,
): Promise<Map<string, string>> {
  const unique = [...new Set(codes)]
  const rendered = await Promise.all(
    unique.map((code) =>
      symbology === 'qr' ? qrSvg(code) : Promise.resolve(code128Svg(code)),
    ),
  )
  return new Map(unique.map((code, i) => [code, rendered[i]]))
}

function labelMarkup(
  label: LabelContent,
  symbol: string,
  symbology: LabelSymbology,
): string {
  const name = `<div class="name" dir="auto">${escapeXml(label.name)}</div>`
  const detail = label.detail
    ? `<div class="detail" dir="auto">${escapeXml(label.detail)}</div>`
    : ''
  const code = `<div class="code">${escapeXml(label.code)}</div>`
  if (symbology === 'qr') {
    return `<div class="label qr"><div class="symbol">${symbol}</div><div class="text">${name}${detail}${code}</div></div>`
  }
  return `<div class="label bars"><div class="head">${name}${detail}</div><div class="symbol">${symbol}</div>${code}</div>`
}

/**
 * A self-contained HTML document of labels, ready for `printHtmlDocument`.
 * Everything is inline (styles and SVG), as the printed invoice is, since it
 * is printed from an iframe with no origin of its own.
 */
export async function labelSheetHtml(
  labels: readonly LabelContent[],
  { layout, symbology }: LabelOptions,
): Promise<string> {
  const rendered = await symbols(
    labels.map((label) => label.code),
    symbology,
  )
  const items = labels.map((label) =>
    labelMarkup(label, rendered.get(label.code) ?? '', symbology),
  )
  const { width, height } = LABEL_SIZES[layout]

  const body =
    layout === 'roll'
      ? items.map((item) => `<section class="page">${item}</section>`).join('')
      : chunk(items, SHEET_COLUMNS * SHEET_ROWS)
          .map(
            (page) => `<section class="page sheet">${page.join('')}</section>`,
          )
          .join('')

  const page =
    layout === 'roll'
      ? `@page { size: ${width}mm ${height}mm; margin: 0; }
         .page { width: ${width}mm; height: ${height}mm; }`
      : `@page { size: A4; margin: 0; }
         .page { width: 210mm; height: 296mm; display: grid;
           grid-template-columns: repeat(${SHEET_COLUMNS}, ${width}mm);
           grid-template-rows: repeat(${SHEET_ROWS}, ${height}mm); }`

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Labels</title>
<style>
  ${page}
  * { box-sizing: border-box; margin: 0; }
  html, body { background: #fff; color: #000; font-family: system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
  .page { overflow: hidden; break-after: page; }
  .page:last-child { break-after: auto; }
  .label { width: ${width}mm; height: ${height}mm; padding: 2mm 3mm; overflow: hidden; }
  .bars { display: flex; flex-direction: column; }
  .bars .head { display: flex; justify-content: space-between; gap: 2mm; align-items: baseline; }
  .bars .symbol { flex: 1; min-height: 0; margin: 1mm 0 0.5mm; }
  .bars .symbol svg { display: block; width: 100%; height: 100%; }
  .qr { display: flex; gap: 2.5mm; align-items: center; }
  .qr .symbol { height: 100%; aspect-ratio: 1; flex: none; }
  .qr .symbol svg { display: block; width: 100%; height: 100%; }
  .qr .text { min-width: 0; display: flex; flex-direction: column; gap: 1mm; }
  .name { font-size: ${layout === 'roll' ? 7 : 9}pt; font-weight: 600; line-height: 1.15; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; min-width: 0; }
  .qr .name { white-space: normal; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; }
  .detail { font-size: ${layout === 'roll' ? 7 : 9}pt; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .code { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: ${layout === 'roll' ? 6.5 : 8}pt; letter-spacing: 0.05em; text-align: center; }
  .qr .code { text-align: start; }
  @media screen { body { background: #eee; } .page { background: #fff; margin: 4mm auto; } }
</style>
</head>
<body>${body}</body>
</html>`
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const pages: T[][] = []
  for (let i = 0; i < items.length; i += size)
    pages.push(items.slice(i, i + size))
  return pages
}

/** One label per copy, in order: copies of the first item, then the next. */
export function repeatLabels(
  labels: readonly LabelContent[],
  copies: number,
): LabelContent[] {
  return labels.flatMap((label) => Array.from({ length: copies }, () => label))
}
