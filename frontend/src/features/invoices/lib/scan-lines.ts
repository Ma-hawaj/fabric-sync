import type { Product } from '@/features/products/types/product'
import type { Material } from '../types/materials'
import {
  createEmptyMaterialLine,
  createEmptyProductLine,
} from '../types/invoice-form'
import type {
  InvoiceMaterialDraft,
  InvoiceProductDraft,
} from '../types/invoice-form'

export interface ScannedLines<T> {
  lines: T[]
  /** The line the scan landed on. */
  index: number
  /** `merged`: an existing line absorbed it; `added`: a line was filled or appended. */
  outcome: 'merged' | 'added'
}

/**
 * Put a scanned product on the invoice. Scanning the same product again
 * counts another unit on its line rather than adding a duplicate line, and a
 * blank line staff already added is filled in before a new one is appended.
 *
 * A filled blank line gets a fresh key so its block remounts and picks up the
 * product (availability text) the way a picker selection would.
 */
export function addScannedProduct(
  lines: readonly InvoiceProductDraft[],
  product: Product,
): ScannedLines<InvoiceProductDraft> {
  const existing = lines.findIndex((line) => line.productId === product.id)
  if (existing !== -1) {
    const line = lines[existing]
    const quantity = typeof line.quantity === 'number' ? line.quantity : 0
    return {
      lines: lines.map((item, i) =>
        i === existing ? { ...item, quantity: quantity + 1 } : item,
      ),
      index: existing,
      outcome: 'merged',
    }
  }

  const filled: InvoiceProductDraft = {
    ...createEmptyProductLine(),
    productId: product.id,
    unitPrice: product.unitPrice,
  }
  return placeLine(lines, filled, (line) => line.productId === '')
}

/**
 * Put a scanned fabric on the invoice. Fabric sells by length, so a second
 * scan of the same material doesn't add a metre: it points at the existing
 * line, where staff enter the quantity.
 */
export function addScannedMaterial(
  lines: readonly InvoiceMaterialDraft[],
  material: Material,
): ScannedLines<InvoiceMaterialDraft> {
  const existing = lines.findIndex((line) => line.materialId === material.id)
  if (existing !== -1) {
    return { lines: [...lines], index: existing, outcome: 'merged' }
  }

  const filled: InvoiceMaterialDraft = {
    ...createEmptyMaterialLine(),
    materialId: material.id,
  }
  return placeLine(lines, filled, (line) => line.materialId === '')
}

function placeLine<T>(
  lines: readonly T[],
  filled: T,
  isBlank: (line: T) => boolean,
): ScannedLines<T> {
  const blank = lines.findIndex(isBlank)
  if (blank !== -1) {
    return {
      lines: lines.map((line, i) => (i === blank ? filled : line)),
      index: blank,
      outcome: 'added',
    }
  }
  return { lines: [...lines, filled], index: lines.length, outcome: 'added' }
}
