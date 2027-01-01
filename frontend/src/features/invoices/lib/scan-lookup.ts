import { apiClient } from '@/lib/api'
import { buildPickerRequestParams } from '@/lib/async-combobox'
import type { PickerFilter } from '@/lib/async-combobox'
import type { ListResponse } from '@/hooks/use-list-query'
import type { Product } from '@/features/products/types/product'
import type { Material } from '../types/materials'

/** What a scanned (or typed) barcode resolved to. */
export type ScanMatch =
  | { kind: 'product'; product: Product }
  | { kind: 'material'; material: Material }
  | { kind: 'none'; code: string }
  /** More than one row carries the code — staff have to fix the catalog. */
  | { kind: 'ambiguous'; code: string }

/**
 * Scanners append whitespace or control characters (a trailing CR/LF or a
 * GS separator from GS1 codes) depending on how they are configured.
 */
export function normalizeScannedCode(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim()
}

const ACTIVE_PRODUCTS: PickerFilter = {
  id: 'isActive',
  value: true,
  variant: 'boolean',
  operator: 'eq',
}

// Two rows are enough to tell "one match" from "ambiguous". The contains
// fallback fetches a few more, since it is filtered to exact matches here.
const EXACT_PAGE = 2
const FALLBACK_PAGE = 20

async function fetchBySku<T extends { sku: string | null }>(
  endpoint: string,
  code: string,
  extra: readonly PickerFilter[],
): Promise<T[]> {
  const fetchRows = async (operator: 'eq' | 'iLike', perPage: number) => {
    const params = buildPickerRequestParams({
      page: 1,
      perPage,
      searchField: 'sku',
      filters: [
        ...extra,
        { id: 'sku', value: code, variant: 'text', operator },
      ],
    })
    const { data } = await apiClient.get<ListResponse<T>>(
      `${endpoint}?${params.toString()}`,
    )
    return data.data
  }

  const exact = await fetchRows('eq', EXACT_PAGE)
  if (exact.length > 0) return exact

  // SKUs are typed by staff and scanners often send upper case, so a miss
  // retries case-insensitively. The API only offers "contains" for that,
  // hence the exact comparison here.
  const wanted = code.toLowerCase()
  const loose = await fetchRows('iLike', FALLBACK_PAGE)
  return loose.filter((row) => row.sku?.toLowerCase() === wanted)
}

/** Decide what a code means from the rows that carry it. */
export function resolveScan(
  code: string,
  products: readonly Product[],
  materials: readonly Material[],
): ScanMatch {
  const total = products.length + materials.length
  if (total === 0) return { kind: 'none', code }
  if (total > 1) return { kind: 'ambiguous', code }
  return products.length === 1
    ? { kind: 'product', product: products[0] }
    : { kind: 'material', material: materials[0] }
}

/**
 * Resolve a code against product and material SKUs. Retired products are not
 * offered, matching the invoice form's product picker.
 */
export async function lookupScannedCode(raw: string): Promise<ScanMatch> {
  const code = normalizeScannedCode(raw)
  if (!code) return { kind: 'none', code }
  const [products, materials] = await Promise.all([
    fetchBySku<Product>('/products', code, [ACTIVE_PRODUCTS]),
    fetchBySku<Material>('/materials', code, []),
  ])
  return resolveScan(code, products, materials)
}
