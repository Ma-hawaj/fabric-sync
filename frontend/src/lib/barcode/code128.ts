/**
 * Code 128 encoding, the 1D barcode every handheld scanner reads. Used to
 * print SKU labels the invoice form's "Scan item" box can read back.
 *
 * Code set B carries printable ASCII; runs of four or more digits switch to
 * code set C, which packs two digits per symbol and keeps labels narrow
 * (a "P12345678" SKU is 9 symbols in B but 6 with a C run).
 */

// Bar/space widths for symbol values 0–105, then the stop pattern. Each
// symbol is 11 modules wide (the stop, 13). From ISO/IEC 15417.
const PATTERNS: readonly string[] = `
212222 222122 222221 121223 121322 131222 122213
122312 132212 221213 221312 231212 112232 122132
122231 113222 123122 123221 223211 221132 221231
213212 223112 312131 311222 321122 321221 312212
322112 322211 212123 212321 232121 111323 131123
131321 112313 132113 132311 211313 231113 231311
112133 112331 132131 113123 113321 133121 313121
211331 231131 213113 213311 213131 311123 311321
331121 312113 312311 332111 314111 221411 431111
111224 111422 121124 121421 141122 141221 112214
112412 122114 122411 142112 142211 241211 221114
413111 241112 134111 111242 121142 121241 114212
124112 124211 411212 421112 421211 212141 214121
412121 111143 111341 131141 114113 114311 411113
411311 113141 114131 311141 411131 211412 211214
211232 2331112
`
  .trim()
  .split(/\s+/)

const CODE_C = 99
const CODE_B = 100
const START_B = 104
const START_C = 105
const STOP = 106

/** Thrown for text a Code 128 set B/C barcode can't carry. */
export class BarcodeTextError extends Error {}

function isDigit(text: string, index: number): boolean {
  const code = text.charCodeAt(index)
  return code >= 48 && code <= 57
}

function digitRun(text: string, from: number): number {
  let end = from
  while (end < text.length && isDigit(text, end)) end += 1
  return end - from
}

/**
 * The symbol values for `text`, start and check symbols included, stop
 * excluded.
 */
export function code128Values(text: string): number[] {
  if (text.length === 0) {
    throw new BarcodeTextError('There is no code to put in a barcode.')
  }
  for (const char of text) {
    const code = char.charCodeAt(0)
    if (char.length !== 1 || code < 32 || code > 126) {
      throw new BarcodeTextError(
        `"${char}" can't go in a barcode. Use letters, digits and common symbols only.`,
      )
    }
  }

  const values: number[] = []
  let set: 'B' | 'C'
  let i = 0

  const leading = digitRun(text, 0)
  if (leading >= 4 || (leading === text.length && leading % 2 === 0)) {
    set = 'C'
    values.push(START_C)
  } else {
    set = 'B'
    values.push(START_B)
  }

  while (i < text.length) {
    if (set === 'C') {
      if (digitRun(text, i) >= 2) {
        values.push(Number(text.slice(i, i + 2)))
        i += 2
        continue
      }
      values.push(CODE_B)
      set = 'B'
      continue
    }

    const run = digitRun(text, i)
    if (run >= 4) {
      // An odd digit goes out in set B first so set C starts on a pair.
      if (run % 2 === 1) {
        values.push(text.charCodeAt(i) - 32)
        i += 1
      }
      values.push(CODE_C)
      set = 'C'
      continue
    }
    values.push(text.charCodeAt(i) - 32)
    i += 1
  }

  const checksum =
    values.reduce((sum, value, index) => sum + value * Math.max(index, 1), 0) %
    103
  values.push(checksum)
  return values
}

/**
 * The barcode as module widths alternating bar, space, bar…, starting with a
 * bar, stop pattern included. Quiet zones are left to the renderer.
 */
export function code128Widths(text: string): number[] {
  return [...code128Values(text), STOP].flatMap((value) =>
    Array.from(PATTERNS[value], Number),
  )
}

/** Total width in modules, quiet zones excluded. */
export function code128ModuleCount(text: string): number {
  return code128Widths(text).reduce((sum, width) => sum + width, 0)
}

/** Exported for tests: the pattern table must stay 11 modules per symbol. */
export const CODE128_PATTERNS: readonly string[] = PATTERNS
