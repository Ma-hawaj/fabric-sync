import { ApiError } from '@/lib/api'

/** Digits after the prefix: 10^8 codes, so a clash is rare and just retried. */
const SKU_DIGITS = 8
const ATTEMPTS = 5

function randomDigits(count: number): string {
  const values = crypto.getRandomValues(new Uint32Array(count))
  return Array.from(values, (value) => String(value % 10)).join('')
}

/**
 * A new SKU such as `P04821937`: a letter saying what it is, then digits,
 * which Code 128 packs two to a symbol so the printed barcode stays narrow.
 */
export function generateSku(
  prefix: string,
  digits: (count: number) => string = randomDigits,
): string {
  return `${prefix}${digits(SKU_DIGITS)}`
}

/**
 * Generates a SKU and saves it with `save`, trying a fresh one when the
 * server says it is taken (409 from the unique constraint). Other failures
 * are passed on.
 */
export async function assignGeneratedSku(
  prefix: string,
  save: (sku: string) => Promise<void>,
  digits?: (count: number) => string,
): Promise<string> {
  for (let attempt = 1; ; attempt += 1) {
    const sku = generateSku(prefix, digits)
    try {
      await save(sku)
      return sku
    } catch (error) {
      const taken = error instanceof ApiError && error.status === 409
      if (!taken || attempt >= ATTEMPTS) throw error
    }
  }
}
