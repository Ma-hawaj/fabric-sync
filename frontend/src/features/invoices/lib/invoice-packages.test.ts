import { describe, expect, it } from 'vitest'
import {
  addPackageThobe,
  movePackageThobe,
  removePackageThobes,
} from './invoice-packages'
import { createEmptyCustomer } from '../types/invoice-form'

describe('package thobes', () => {
  it('replaces the untouched order a new form starts with', () => {
    const { customers } = addPackageThobe([createEmptyCustomer()], 'a')
    expect(customers[0].orders.map((order) => order.packageKey)).toEqual(['a'])
  })

  it('keeps an order that has been filled in', () => {
    const customer = createEmptyCustomer()
    customer.orders[0].materialId = 'fabric'
    const { customers } = addPackageThobe([customer], 'a')
    expect(customers[0].orders).toHaveLength(2)
  })

  it('creates a customer block when there is none', () => {
    const { customers } = addPackageThobe([], 'a')
    expect(customers).toHaveLength(1)
    expect(customers[0].orders).toHaveLength(1)
  })

  it('moves a thobe to another customer and refills the first', () => {
    const added = addPackageThobe(
      [createEmptyCustomer(), createEmptyCustomer()],
      'a',
      {},
      0,
    )
    const moved = movePackageThobe(added.customers, added.orderKey, 1)
    expect(moved[0].orders[0].packageKey).toBeUndefined()
    expect(moved[1].orders.map((order) => order.packageKey)).toEqual(['a'])
  })

  it('removes a package’s thobes with it', () => {
    const { customers } = addPackageThobe([createEmptyCustomer()], 'a')
    const [customer] = removePackageThobes(customers, 'a')
    expect(customer.orders).toHaveLength(1)
    expect(customer.orders[0].packageKey).toBeUndefined()
  })
})
