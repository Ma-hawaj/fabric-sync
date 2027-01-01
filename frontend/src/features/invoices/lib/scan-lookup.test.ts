import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Product } from '@/features/products/types/product'
import type { Material } from '../types/materials'

import { apiClient } from '@/lib/api'

import {
  lookupScannedCode,
  normalizeScannedCode,
  resolveScan,
} from './scan-lookup'

const product = { id: 'p-1', sku: 'CL-1' } as Product
const material = { id: 'm-1', sku: 'JC-100' } as Material

function filtersOf(url: string) {
  const params = new URL(url, 'http://test').searchParams
  return JSON.parse(params.get('filters') ?? '[]') as {
    id: string
    value: unknown
    operator: string
  }[]
}

function page<T>(data: T[]) {
  return {
    data: { data, page: 1, perPage: 2, total: data.length, pageCount: 1 },
  }
}

describe('normalizeScannedCode', () => {
  it('drops the control characters and whitespace scanners append', () => {
    expect(normalizeScannedCode(' JC-100\r\n')).toBe('JC-100')
    expect(normalizeScannedCode('01\u001d12345')).toBe('0112345')
  })
})

describe('resolveScan', () => {
  it('names the single match', () => {
    expect(resolveScan('CL-1', [product], [])).toEqual({
      kind: 'product',
      product,
    })
    expect(resolveScan('JC-100', [], [material])).toEqual({
      kind: 'material',
      material,
    })
  })

  it('reports a miss and a code shared by several rows', () => {
    expect(resolveScan('X', [], []).kind).toBe('none')
    expect(resolveScan('X', [product], [material]).kind).toBe('ambiguous')
    expect(resolveScan('X', [product, product], []).kind).toBe('ambiguous')
  })
})

describe('lookupScannedCode', () => {
  // A spy on the real client: the API module is not mocked, so a stray call
  // through anything else would still fail loudly.
  const get = vi.spyOn(apiClient, 'get')
  beforeEach(() => {
    get.mockReset()
  })

  it('matches the SKU exactly and only offers active products', async () => {
    const urls: string[] = []
    get.mockImplementation((url) => {
      urls.push(url)
      return Promise.resolve(
        url.startsWith('/products') ? page([product]) : page([]),
      )
    })

    await expect(lookupScannedCode('CL-1\n')).resolves.toEqual({
      kind: 'product',
      product,
    })

    const productUrl = urls.find((url) => url.startsWith('/products'))
    expect(filtersOf(productUrl ?? '')).toEqual([
      { id: 'isActive', value: true, variant: 'boolean', operator: 'eq' },
      { id: 'sku', value: 'CL-1', variant: 'text', operator: 'eq' },
    ])
  })

  it('falls back to a case-insensitive match, ignoring longer SKUs', async () => {
    const lower = { ...material, sku: 'jc-100' }
    const longer = { ...material, id: 'm-2', sku: 'jc-1000' }
    get.mockImplementation((url) => {
      if (url.startsWith('/products')) return Promise.resolve(page([]))
      const sku = filtersOf(url).find((filter) => filter.id === 'sku')!
      return Promise.resolve(
        sku.operator === 'eq' ? page([]) : page([lower, longer]),
      )
    })

    await expect(lookupScannedCode('JC-100')).resolves.toEqual({
      kind: 'material',
      material: lower,
    })
  })

  it('does not query for a blank scan', async () => {
    await expect(lookupScannedCode('  \r\n')).resolves.toEqual({
      kind: 'none',
      code: '',
    })
    expect(get).not.toHaveBeenCalled()
  })
})
