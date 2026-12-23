import { describe, expect, it } from 'vitest'
import { packageFormSchema } from './package-schema'
import {
  createEmptyPackageForm,
  createEmptyPackageProduct,
} from '../types/package-form'

function valid() {
  return {
    ...createEmptyPackageForm(),
    name: 'Eid',
    price: 30,
    maxFabricPrice: 40,
  }
}

function issues(value: unknown) {
  const result = packageFormSchema.safeParse(value)
  return result.success ? [] : result.error.issues
}

describe('packageFormSchema', () => {
  it('accepts a thobe in a price range or any fabric', () => {
    expect(issues(valid())).toEqual([])
    expect(issues({ ...valid(), anyFabric: true, maxFabricPrice: '' })).toEqual(
      [],
    )
  })

  it('needs a limit unless any fabric is chosen', () => {
    const [issue] = issues({ ...valid(), maxFabricPrice: '' })
    expect(issue.message).toMatch(/lowest or highest/i)
    expect(issue.path).toEqual(['maxFabricPrice'])
  })

  it('rejects a range that ends below its start', () => {
    const [issue] = issues({
      ...valid(),
      minFabricPrice: 40,
      maxFabricPrice: 20,
    })
    expect(issue.message).toMatch(/at or above/i)
    expect(issue.path).toEqual(['maxFabricPrice'])
  })

  it('needs something in it', () => {
    const [issue] = issues({ ...valid(), thobeCount: 0 })
    expect(issue.message).toMatch(/at least one/i)
    expect(issue.path).toEqual(['thobeCount'])
  })

  it('rejects a repeated product', () => {
    const line = { ...createEmptyPackageProduct(), productId: 'p' }
    const [issue] = issues({ ...valid(), products: [line, line] })
    expect(issue.message).toMatch(/only be added once/i)
    expect(issue.path).toEqual(['products', 1, 'productId'])
  })

  it('matches the server’s two-decimal quantity limit', () => {
    const line = (quantity: number) => ({
      ...createEmptyPackageProduct(),
      productId: 'p',
      quantity,
    })
    expect(issues({ ...valid(), products: [line(1.01)] })).toEqual([])
    const [issue] = issues({ ...valid(), products: [line(1.001)] })
    expect(issue.message).toMatch(/two decimal places/i)
    expect(issue.path).toEqual(['products', 0, 'quantity'])
    const [tiny] = issues({ ...valid(), products: [line(0.001)] })
    expect(tiny.message).toMatch(/greater than 0/i)
  })

  it('takes an "any size" item by family, in whole pieces', () => {
    const line = (quantity: number) => ({
      ...createEmptyPackageProduct('family'),
      familyId: 'shemagh',
      quantity,
    })
    expect(issues({ ...valid(), products: [line(2)] })).toEqual([])
    const [half] = issues({ ...valid(), products: [line(1.5)] })
    expect(half.message).toMatch(/whole number/i)
    expect(half.path).toEqual(['products', 0, 'quantity'])
    const [missing] = issues({
      ...valid(),
      products: [{ ...line(1), familyId: '' }],
    })
    expect(missing.message).toMatch(/pick a product family/i)
    expect(missing.path).toEqual(['products', 0, 'familyId'])
  })
})
