import { describe, expect, it } from 'vitest'
import {
  createEmptyNewProductFamilyForm,
  newProductFamilyPayload,
  newProductFamilySchema,
  sizeName,
} from './new-product-family-schema'

function form() {
  return {
    ...createEmptyNewProductFamilyForm(),
    name: 'Shemagh',
    unitPrice: 35,
  }
}

describe('newProductFamilySchema', () => {
  it('starts with three sizes, which a priced name makes valid', () => {
    const value = form()
    value.sizes = value.sizes.map((size) => ({
      ...size,
      name: sizeName('Shemagh', size.name),
    }))
    expect(value.sizes.map((size) => size.name)).toEqual([
      'Shemagh S',
      'Shemagh M',
      'Shemagh L',
    ])
    expect(newProductFamilySchema.safeParse(value).success).toBe(true)
  })

  it('refuses the same size twice, ignoring case and spacing', () => {
    const value = form()
    value.sizes[2].name = '  s '
    const result = newProductFamilySchema.safeParse(value)
    expect(result.success).toBe(false)
    const issue = result.error?.issues[0]
    expect(issue?.message).toMatch(/already listed/i)
    expect(issue?.path).toEqual(['sizes', 2, 'name'])
  })

  it('asks where opening stock is when a size has a quantity', () => {
    const value = form()
    value.sizes[0].quantity = 5
    const result = newProductFamilySchema.safeParse(value)
    expect(result.error?.issues[0]?.message).toMatch(/opening stock/i)
    expect(result.error?.issues[0]?.path).toEqual(['locationId'])
  })
})

describe('newProductFamilyPayload', () => {
  it('sends sizes that follow the family price, stock only where counted', () => {
    const value = { ...form(), locationId: 'l1' }
    value.sizes[0].quantity = 5
    value.sizes[1].sku = ' SH-M '
    const payload = newProductFamilyPayload(value)
    expect(payload.unitPrice).toBe(35)
    expect(payload.variants[0]).toEqual({
      name: 'S',
      sku: null,
      entries: [{ locationId: 'l1', quantity: 5 }],
    })
    expect(payload.variants[1]).toMatchObject({ sku: 'SH-M', entries: [] })
    expect(payload.variants.every((variant) => !('unitPrice' in variant))).toBe(
      true,
    )
  })
})
