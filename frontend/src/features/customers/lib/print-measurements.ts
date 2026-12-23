import { printHtmlDocument } from '@/lib/print-document'
import {
  MEASUREMENT_GROUPS,
  fieldsInGroup,
  measurementValue,
} from '../data/measurement-fields'
import type { MeasurementField } from '../data/measurement-fields'
import {
  THOBE_BACK_ARROWS,
  THOBE_BACK_DIMS,
  THOBE_BACK_ELLIPSES,
  THOBE_BACK_PATHS,
  THOBE_FRONT_ARROWS,
  THOBE_FRONT_DIMS,
  THOBE_FRONT_ELLIPSES,
  THOBE_FRONT_PATHS,
  THOBE_VALUE_SLOTS,
  THOBE_VIEWBOX,
} from '../components/thob-diagram'
import type { Customer, Measurement } from '../types/customers'
import { formatMeasurement } from './format-measurement'

const ACCENT = '#1d4ed8'
const INK = '#10151c'
const MUTED = '#6b7280'
const RULE = '#d8dee7'

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function ellipseSvg(e: {
  cx: number
  cy: number
  rx: number
  ry: number
  rotate?: { angle: number; cx: number; cy: number }
  strokeWidth?: number
}): string {
  const transform = e.rotate
    ? ` transform="rotate(${e.rotate.angle} ${e.rotate.cx} ${e.rotate.cy})"`
    : ''
  const width = e.strokeWidth ? ` stroke-width="${e.strokeWidth}"` : ''
  return `<ellipse class="thob-garment" cx="${e.cx}" cy="${e.cy}" rx="${e.rx}" ry="${e.ry}"${transform}${width} />`
}

// The print styling below (with the .thob-* rules in the page's <style>) is a
// copy of backend/templates/thob-sheet.html and thob-sheet.css, so this sheet
// looks the same as the order sheet's. Change them together.

/** Enlarges every number on the sheet, keeping each slot's relative size. */
const VALUE_SCALE = 1.2

/** Nudges (viewBox units) for neighbours the larger numbers would run together. */
const SLOT_DX: Partial<Record<string, number>> = {
  neckSize: -14,
  shoulderF: 14,
}

/** Fraction glyphs are drawn far smaller than digits; enlarge them so "16 ½" doesn't read as "16". */
function thobValueText(value: string): string {
  return escapeHtml(value).replace(
    /[½¼¾⅛⅜⅝⅞⅓⅔]/g,
    '<tspan class="thob-frac">$&</tspan>',
  )
}

/**
 * The thobe sheet: front + back silhouettes in one SVG with every recorded
 * value at its slot, drawn as on the printed order sheet. Fields the snapshot didn't capture are skipped —
 * matching the on-screen `ThobDiagram`, which renders nothing for them.
 */
function thobeSheetSvg(measurement: Measurement): string {
  const values = measurement as unknown as Record<string, unknown>

  let svg =
    `<svg class="thob-svg" viewBox="${THOBE_VIEWBOX}" role="img" ` +
    `aria-label="Thobe measurement sheet">`

  svg += '<g class="thob-garment-group">'
  for (const e of THOBE_FRONT_ELLIPSES) svg += ellipseSvg(e)
  for (const p of THOBE_FRONT_PATHS) {
    const extra = p.grey ? ' stroke="#999" stroke-width="0.8"' : ''
    svg += `<path class="thob-garment" d="${p.d}"${extra} />`
  }
  for (const e of THOBE_BACK_ELLIPSES) {
    // The yoke circle doubles as the full-body callout anchor — drawn only
    // when that value was recorded.
    if (e.when) {
      const v = values[e.when]
      if (v === undefined || v === null || v === '') continue
    }
    svg += ellipseSvg(e)
  }
  for (const p of THOBE_BACK_PATHS) {
    const extra = p.dashed ? ' stroke-dasharray="6 3" stroke-width="1"' : ''
    svg += `<path class="thob-garment" d="${p.d}"${extra} />`
  }
  svg += '</g>'

  svg += '<g class="thob-dim-group">'
  for (const d of [...THOBE_FRONT_DIMS, ...THOBE_BACK_DIMS]) {
    svg += `<path class="thob-dim" d="${d}" />`
  }
  for (const d of [...THOBE_FRONT_ARROWS, ...THOBE_BACK_ARROWS]) {
    svg += `<path class="thob-arrow" d="${d}" />`
  }
  svg += '</g>'

  svg += '<g font-family="Arial, sans-serif" direction="ltr">'
  for (const slot of THOBE_VALUE_SLOTS) {
    const value = values[slot.key]
    if (value === undefined || value === null || value === '') continue
    const text = thobValueText(formatMeasurement(value as string | number))
    const x = slot.x + (SLOT_DX[slot.id] ?? 0)
    const size = (slot.size * VALUE_SCALE).toFixed(1)
    const position = `x="${x}" y="${slot.y}" font-size="${size}" text-anchor="middle"`
    svg +=
      `<g><title>${escapeHtml(slot.label)}</title>` +
      `<text ${position} class="thob-value thob-halo">${text}</text>` +
      `<text ${position} class="thob-value">${text}</text></g>`
  }
  svg += '</g>'

  svg += '</svg>'
  return svg
}

/** Value as it appears in the measurement grid, without a unit. */
function gridValue(field: MeasurementField, value: unknown): string {
  if (value === undefined || value === null || value === '') return ''
  if (field.input.kind === 'number') {
    return formatMeasurement(Number(value))
  }
  return String(value).trim()
}

function groupCard(
  title: string,
  fields: MeasurementField[],
  measurement: Measurement,
): string {
  const rows = fields
    .map((field) => {
      const value = measurementValue(measurement, field)
      if (value === undefined || value === null || value === '') return null
      return (
        `<div class="m"><span>${escapeHtml(field.label)}</span>` +
        `<span class="num">${escapeHtml(gridValue(field, value))}</span></div>`
      )
    })
    .filter(Boolean)
  // An empty group (e.g. no pocket values recorded) prints nothing — the
  // grid only carries what the snapshot actually captured.
  if (rows.length === 0) return ''
  return (
    `<div class="measurement-group"><h3>${escapeHtml(title)}</h3>` +
    `<div class="measurement-grid">${rows.join('')}</div></div>`
  )
}

function measurementsGrid(measurement: Measurement): string {
  const groups = MEASUREMENT_GROUPS.map((group) =>
    groupCard(group.title, fieldsInGroup(group.id), measurement),
  ).join('')

  const date = formatMeasurementDate(measurement.date)
  // Record-level choices ride the Recorded card rather than any diagram
  // group — they describe the record, and legacy snapshots may not have
  // them, so each row only prints when captured.
  const metaRows = [
    measurement.type
      ? `<div class="m"><span>Type</span>` +
        `<span class="num">${escapeHtml(measurement.type)}</span></div>`
      : '',
    measurement.fit
      ? `<div class="m"><span>Fit</span>` +
        `<span class="num">${escapeHtml(measurement.fit)}</span></div>`
      : '',
  ].join('')
  return (
    groups +
    `<div class="measurement-group"><h3>Recorded</h3>` +
    `<div class="measurement-grid">` +
    metaRows +
    `<div class="m"><span>Measured on</span>` +
    `<span class="num" dir="ltr">${escapeHtml(date)}</span></div>` +
    `</div></div>`
  )
}

function formatMeasurementDate(date: Date | string): string {
  return new Date(date).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

export function generateMeasurementsHtml(
  customer: Customer,
  measurement: Measurement,
): string {
  return `<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
<meta charset="utf-8"/>
<title>Measurements - ${escapeHtml(measurement.readableId)} - ${escapeHtml(customer.name)}</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  :root {
    --ink: ${INK};
    --muted: ${MUTED};
    --rule: ${RULE};
    --tint: #f4f6f9;
    --accent: ${ACCENT};
  }
  body {
    margin: 0;
    padding: 12mm;
    font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
    font-size: 11px;
    line-height: 1.5;
    color: var(--ink);
    background: #fff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  @media print { body { padding: 0; } }
  header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    padding-bottom: 10px;
    border-bottom: 2px solid var(--ink);
  }
  .company-name {
    margin: 0;
    font-size: 19px;
    font-weight: 700;
    line-height: 1.25;
  }
  .company-meta { margin-top: 5px; color: var(--muted); font-size: 10px; }
  .company-meta div + div { margin-top: 1px; }
  .doc-title { text-align: right; flex-shrink: 0; }
  .doc-title h2 { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: 0.02em; }
  .doc-number {
    margin-top: 6px;
    font-family: 'SFMono-Regular', Consolas, monospace;
    font-size: 14px;
    font-weight: 700;
    color: var(--accent);
    direction: ltr;
  }
  h2.section-title {
    margin: 16px 0 6px;
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .thob-sheet {
    margin-top: 10px;
  }
  .thob-panel {
    border: 1px solid var(--rule);
    border-radius: 6px;
    padding: 8px 10px;
  }
  .thob-svg { display: block; width: 100%; height: 460px; margin: 0 auto; }
  .thob-garment {
    fill: none;
    stroke: var(--ink);
    stroke-width: 1.2;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .thob-dim { fill: none; stroke: var(--ink); stroke-width: 1; }
  .thob-arrow { fill: var(--ink); }
  .thob-value { font-weight: 700; fill: #000; }
  /* A wide white outline clears garment lines and arrowheads from behind the digits. */
  .thob-halo { fill: #fff; stroke: #fff; stroke-width: 7; stroke-linejoin: round; }
  .thob-frac { font-size: 1.3em; }
  .measurements {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    margin-top: 10px;
  }
  .measurement-group {
    border: 1px solid var(--rule);
    border-radius: 6px;
    padding: 8px 10px;
    background: var(--tint);
  }
  .measurement-group h3 {
    margin: 0 0 5px;
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .measurement-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px 12px;
  }
  .measurement-group .m {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    border-bottom: 1px dotted var(--rule);
    padding-bottom: 2px;
  }
  .measurement-group .m span:first-child { color: var(--muted); font-size: 9.5px; }
  .measurement-group .m span:last-child { font-weight: 600; }
  .num {
    text-align: right;
    direction: ltr;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  footer {
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid var(--rule);
    text-align: center;
    color: var(--muted);
    font-size: 9.5px;
  }
</style>
</head>
<body>
  <header>
    <div>
      <h1 class="company-name">
        ${escapeHtml(customer.name)}
      </h1>
      <div class="company-meta">
        <div dir="ltr">${escapeHtml(customer.mobileNo)}</div>
      </div>
    </div>
    <div class="doc-title">
      <h2>
        Customer Measurements
      </h2>
      <div class="doc-number" dir="ltr">${escapeHtml(measurement.readableId)}</div>
      <div>${escapeHtml(formatMeasurementDate(measurement.date))}</div>
    </div>
  </header>

  <h2 class="section-title">Thobe Sheet</h2>
  <div class="thob-sheet">
    <div class="thob-panel">
      ${thobeSheetSvg(measurement)}
    </div>
  </div>

  <div class="measurements">
    ${measurementsGrid(measurement)}
  </div>

  <footer>
    Thank you for your business
    <div dir="ltr">${escapeHtml(formatMeasurementDate(measurement.date))}</div>
  </footer>
</body>
</html>`
}

export async function printMeasurements(
  customer: Customer,
  measurement: Measurement | undefined,
): Promise<void> {
  if (!measurement) return
  const html = generateMeasurementsHtml(customer, measurement)

  await printHtmlDocument(html, 'measurements')
}
