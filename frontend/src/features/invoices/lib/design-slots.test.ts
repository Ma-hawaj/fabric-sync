import { describe, expect, it } from 'vitest'
import {
  describeDesigns,
  designDefaultsFromOptions,
  designValuesFrom,
  hasAnyDesign,
  sameDesigns,
  usableDesigns,
} from './design-slots'
import {
  createEmptyCustomer,
  createEmptyInvoiceForm,
  createEmptyOrder,
} from '../types/invoice-form'
import type { DesignOption } from '@/features/design-options/types/design-option'

function option(
  category: string,
  slug: string,
  overrides: Partial<DesignOption> = {},
): DesignOption {
  return {
    id: `${category}-${slug}`,
    category,
    slug,
    label: slug,
    cost: 0,
    sortOrder: 1,
    isActive: true,
    isDefault: false,
    hasImage: false,
    imageUrl: '',
    ...overrides,
  }
}

describe('designDefaultsFromOptions', () => {
  it('maps one active default per slot to its invoice field', () => {
    const defaults = designDefaultsFromOptions([
      option('thob_type', 'saudi', { isDefault: true }),
      option('neck', 'china', { isDefault: true }),
      option('emd', '6', { isDefault: true, cost: 5 }),
      option('sleeve', 'straight'),
    ])
    expect(defaults).toEqual({ thobeType: 'saudi', collar: 'china', emd: '6' })
  })

  it('ignores retired defaults and options without a default flag', () => {
    expect(
      designDefaultsFromOptions([
        option('thob_type', 'old', { isActive: false, isDefault: true }),
        option('neck', 'plain'),
      ]),
    ).toEqual({})
  })
})

describe('invoice form defaults', () => {
  it('prefills new orders, customers and invoices from the catalog defaults', () => {
    const defaults = { thobeType: 'saudi', fPocket: 'straight' }
    expect(createEmptyOrder(defaults)).toMatchObject(defaults)
    expect(createEmptyCustomer(defaults).orders[0]).toMatchObject(defaults)
    expect(
      createEmptyInvoiceForm(defaults).customers[0].orders[0],
    ).toMatchObject(defaults)
    expect(createEmptyOrder().thobeType).toBe('')
  })
})

describe('last order designs', () => {
  const stored = {
    thobeType: 'saudi',
    collar: 'round',
    sleeve: null,
    fPocket: null,
    sPocket: null,
    patti: null,
    emd: 'Legacy text',
  }

  it('reads blank slots as not specified', () => {
    const values = designValuesFrom(stored)
    expect(values.sleeve).toBe('')
    expect(hasAnyDesign(values)).toBe(true)
    expect(hasAnyDesign(designValuesFrom({}))).toBe(false)
  })

  it('compares against a draft slot by slot', () => {
    const values = designValuesFrom(stored)
    expect(sameDesigns({ ...createEmptyOrder(), ...values }, values)).toBe(true)
    expect(
      sameDesigns({ ...createEmptyOrder(), ...values, sleeve: 'cuff' }, values),
    ).toBe(false)
  })

  it('describes the chosen options by label, keeping unknown values', () => {
    expect(
      describeDesigns(designValuesFrom(stored), [
        option('thob_type', 'saudi', { label: 'Saudi' }),
        option('neck', 'round', { label: 'Round collar' }),
      ]),
    ).toBe('Thob Type Saudi · Collar Round collar · EMD Legacy text')
  })
  it('copies only slots a new order can still take', () => {
    const { designs, unavailable } = usableDesigns(designValuesFrom(stored), [
      option('thob_type', 'saudi', { label: 'Saudi' }),
      option('neck', 'round', { label: 'Round collar', isActive: false }),
    ])
    expect(designs).toEqual({
      thobeType: 'saudi',
      fPocket: '',
      sPocket: '',
      sleeve: '',
      patti: '',
    })
    expect(unavailable).toEqual(['Collar Round collar', 'EMD Legacy text'])
  })
  it('has nothing to copy when no stored option is in the catalog', () => {
    // An imported order, written before the catalog, keeps free text.
    expect(usableDesigns(designValuesFrom(stored), []).copyable).toBe(false)
    expect(
      usableDesigns(designValuesFrom(stored), [
        option('thob_type', 'saudi', { label: 'Saudi' }),
      ]).copyable,
    ).toBe(true)
  })
})
