import { describe, expect, it } from 'vitest'
import { packageFormSchema } from './package-schema'
import { packagePayload } from '../hooks/use-save-package'
import {
  createEmptyPackageForm,
  createEmptyPackageOption,
  createEmptyPackageProduct,
  packageToFormValues,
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

  it('needs a choice to have two different options, in whole pieces', () => {
    const cap = { ...createEmptyPackageOption(), productId: 'cap' }
    const shemagh = {
      ...createEmptyPackageOption('family'),
      familyId: 'shemagh',
    }
    const choice = (options: Array<typeof cap>, quantity = 1) => ({
      ...createEmptyPackageProduct('choice'),
      options,
      quantity,
    })
    const alone = { ...createEmptyPackageProduct(), productId: 'cap' }
    // An option may also be in the package on its own.
    expect(
      issues({ ...valid(), products: [alone, choice([cap, shemagh])] }),
    ).toEqual([])

    const [single] = issues({ ...valid(), products: [choice([cap])] })
    expect(single.message).toMatch(/at least two/i)
    expect(single.path).toEqual(['products', 0, 'options'])
    const [repeated] = issues({ ...valid(), products: [choice([cap, cap])] })
    expect(repeated.message).toMatch(/only be added once/i)
    expect(repeated.path).toEqual(['products', 0, 'options', 1, 'productId'])
    const [blank] = issues({
      ...valid(),
      products: [choice([cap, { ...shemagh, familyId: '' }])],
    })
    expect(blank.path).toEqual(['products', 0, 'options', 1, 'familyId'])
    const [half] = issues({
      ...valid(),
      products: [choice([cap, shemagh], 1.5)],
    })
    expect(half.path).toEqual(['products', 0, 'quantity'])
  })

  it('sends a saved choice back as its options', () => {
    const values = packageToFormValues({
      id: 'k',
      name: 'Eid',
      price: 30,
      thobeCount: 0,
      isActive: true,
      minFabricPrice: null,
      maxFabricPrice: null,
      products: [
        {
          id: 'i',
          productId: null,
          familyId: null,
          options: [
            { productId: 'cap', familyId: null, name: 'Cap' },
            { productId: null, familyId: 'shemagh', name: 'Shemagh' },
          ],
          name: 'Cap or Shemagh (any size)',
          quantity: 2,
          unitPrice: null,
        },
      ],
    })
    expect(packagePayload(values).products).toEqual([
      {
        options: [{ productId: 'cap' }, { familyId: 'shemagh' }],
        quantity: 2,
      },
    ])
  })
})
