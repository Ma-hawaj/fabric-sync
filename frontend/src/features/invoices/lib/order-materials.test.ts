import { describe, expect, it } from 'vitest'
import {
  designsToFollow,
  duplicateOrder,
  groupOrders,
  linkDesignGroups,
  materialOrder,
  orderLabels,
  ordersForSaving,
  relinksOnRemove,
} from './order-materials'
import { createEmptyOrder } from '../types/invoice-form'
import type { InvoiceOrderDraft } from '../types/invoice-form'

function order(overrides: Partial<InvoiceOrderDraft> = {}): InvoiceOrderDraft {
  return { ...createEmptyOrder(), ...overrides }
}

describe('order materials', () => {
  const lead = order({
    key: 'a',
    collar: 'round',
    materialId: 'white',
    materialAmount: 3.5,
    moreDetails: 'Long sleeves',
    isUrgent: true,
    originalOrderId: 'saved',
  })

  it('makes another material with the designs and length, not the fabric', () => {
    const material = materialOrder(lead)
    expect(material).toMatchObject({
      linkedToKey: 'a',
      collar: 'round',
      materialAmount: 3.5,
      materialId: '',
      moreDetails: '',
      isUrgent: false,
    })
    expect(material.originalOrderId).toBeUndefined()
  })

  it('groups materials under their order and labels them', () => {
    const orders = [
      lead,
      order({ key: 'b' }),
      order({ key: 'a2', linkedToKey: 'a' }),
      order({ key: 'a3', linkedToKey: 'a' }),
      order({ key: 'lost', linkedToKey: 'gone' }),
    ]
    expect(
      groupOrders(orders).map(({ lead: first, materials }) => [
        first.index,
        materials.map(({ index }) => index),
      ]),
    ).toEqual([
      [0, [2, 3]],
      [1, []],
      [4, []],
    ])
    expect(Object.fromEntries(orderLabels(orders))).toEqual({
      a: 'Order 1',
      a2: 'Order 1 · Material 2',
      a3: 'Order 1 · Material 3',
      b: 'Order 2',
      lost: 'Order 3',
    })
  })

  it('lists only the designs that differ from the lead', () => {
    expect(
      designsToFollow(order({ collar: 'square', sleeve: '' }), lead),
    ).toEqual({ collar: 'round' })
  })

  it('makes the next material the lead when an order is removed', () => {
    const orders = [
      lead,
      order({ key: 'a2', linkedToKey: 'a' }),
      order({ key: 'b' }),
      order({ key: 'a3', linkedToKey: 'a' }),
    ]
    expect([...relinksOnRemove(orders, 0)]).toEqual([
      [1, undefined],
      [3, 'a2'],
    ])
    expect(relinksOnRemove(orders, 1).size).toBe(0)
    expect(relinksOnRemove(orders, 2).size).toBe(0)
  })

  it('duplicates an order as a new, unlinked order', () => {
    const copy = duplicateOrder({ ...lead, linkedToKey: 'x' })
    expect(copy.key).not.toBe(lead.key)
    expect(copy).toMatchObject({ collar: 'round', materialId: 'white' })
    expect(copy.linkedToKey).toBeUndefined()
    expect(copy.originalOrderId).toBeUndefined()
  })
  it('saves an order and its materials together under one group', () => {
    const orders = [
      lead,
      order({ key: 'b' }),
      order({ key: 'a2', linkedToKey: 'a' }),
    ]
    expect(
      ordersForSaving(orders).map(({ order: saved, designGroup }) => [
        saved.key,
        designGroup,
      ]),
    ).toEqual([
      ['a', 'a'],
      ['a2', 'a'],
      ['b', null],
    ])
  })

  it('turns a saved group back into an order with materials', () => {
    const linked = linkDesignGroups(
      [order({ key: 'x' }), order({ key: 'y' }), order({ key: 'z' })],
      ['g1', null, 'g1'],
    )
    expect(linked.map((draft) => draft.linkedToKey)).toEqual([
      undefined,
      undefined,
      'x',
    ])
  })
})
