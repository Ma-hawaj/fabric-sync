import { describe, expect, it } from 'vitest'
import {
  addPackageThobe,
  createPackageDraft,
  movePackageThobe,
  packageChoices,
  packageDraftFromEdit,
  removePackageThobes,
  replacePackageThobe,
} from './invoice-packages'
import { createEmptyCustomer, createEmptyOrder } from '../types/invoice-form'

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

  it('takes a moved or removed thobe out of its design group', () => {
    const thobe = {
      ...createEmptyOrder(),
      key: 't',
      packageKey: 'a',
      collar: 'round',
    }
    const follower = {
      ...createEmptyOrder(),
      key: 'f',
      collar: 'round',
      linkedToKey: 't',
    }
    const linked = [
      { ...createEmptyCustomer(), orders: [thobe, follower] },
      createEmptyCustomer(),
    ]
    const moved = movePackageThobe(linked, 't', 1)
    expect(moved[0].orders.map((order) => order.linkedToKey)).toEqual([
      undefined,
    ])
    expect(moved[1].orders.at(-1)?.linkedToKey).toBeUndefined()
    const [customer] = removePackageThobes(linked, 'a')
    expect(
      customer.orders.map((order) => [order.key, order.linkedToKey]),
    ).toEqual([['f', undefined]])
  })

  it('keeps a blank order that package thobes follow for their designs', () => {
    const lead = { ...createEmptyOrder(), key: 'lead' }
    const thobe = {
      ...createEmptyOrder(),
      key: 't',
      packageKey: 'a',
      linkedToKey: 'lead',
    }
    const blank = { ...createEmptyOrder(), key: 'blank' }
    const customer = { ...createEmptyCustomer(), orders: [lead, thobe, blank] }
    const added = addPackageThobe([customer], 'b')
    expect(added.customers[0].orders.map((order) => order.key)).toEqual([
      'lead',
      't',
      added.orderKey,
    ])
  })

  it('puts a standalone order in place of a blank package thobe', () => {
    const customer = createEmptyCustomer()
    customer.orders[0].materialId = 'fabric'
    const added = addPackageThobe([customer], 'a')
    const [replaced] = replacePackageThobe(
      added.customers,
      added.orderKey,
      customer.orders[0].key,
    )
    expect(replaced.orders).toEqual([
      { ...customer.orders[0], packageKey: 'a' },
    ])
  })

  it('swaps with a filled-in or saved package thobe', () => {
    const customer = createEmptyCustomer()
    customer.orders[0].materialId = 'fabric'
    const added = addPackageThobe([customer], 'a')
    for (const filled of [
      { materialId: 'other' },
      { originalOrderId: 'saved' },
    ]) {
      const customers = added.customers.map((block) => ({
        ...block,
        orders: block.orders.map((order) =>
          order.key === added.orderKey ? { ...order, ...filled } : order,
        ),
      }))
      const [swapped] = replacePackageThobe(
        customers,
        added.orderKey,
        customer.orders[0].key,
      )
      expect(swapped.orders.map((order) => order.packageKey)).toEqual([
        'a',
        undefined,
      ])
      expect(swapped.orders[1]).toMatchObject(filled)
    }
  })

  it('keeps the replacing order with its own customer', () => {
    const first = createEmptyCustomer()
    first.orders[0].materialId = 'fabric'
    const added = addPackageThobe([first, createEmptyCustomer()], 'a')
    const replaced = replacePackageThobe(
      added.customers,
      added.orderKey,
      first.orders[0].key,
    )
    expect(replaced[0].orders.map((order) => order.packageKey)).toEqual(['a'])
    expect(replaced[1].orders.map((order) => order.packageKey)).toEqual([
      undefined,
    ])
  })

  it('keeps an order whose urgency or design was already chosen', () => {
    const urgent = createEmptyCustomer()
    urgent.orders[0].isUrgent = true
    expect(addPackageThobe([urgent], 'a').customers[0].orders).toHaveLength(2)

    const designed = createEmptyCustomer({ collar: 'saudi' })
    designed.orders[0].collar = 'qatari'
    expect(
      addPackageThobe([designed], 'a', { collar: 'saudi' }).customers[0].orders,
    ).toHaveLength(2)
  })

  it('still replaces a blank order that carries the design defaults', () => {
    const customer = createEmptyCustomer({ collar: 'saudi' })
    customer.orders[0].productionLocationId = 'branch'
    const { customers } = addPackageThobe([customer], 'a', { collar: 'saudi' })
    expect(customers[0].orders.map((order) => order.packageKey)).toEqual(['a'])
  })
})

describe('"any size" package items', () => {
  const shemagh = {
    familyId: 'shemagh',
    name: 'Shemagh',
    quantity: 4,
    variants: [],
    picks: [
      { productId: 's', branchId: 'store' },
      { productId: 'l', branchId: 'store' },
      { productId: 's', branchId: 'store' },
      { productId: 's', branchId: 'riffa' },
    ],
  }

  it('sends one choice per size, and location, adding up equal pieces', () => {
    const draft = {
      ...createPackageDraft(
        {
          id: 'pack',
          name: 'Eid',
          price: 30,
          thobeCount: 0,
          isActive: true,
          products: [],
          minFabricPrice: null,
          maxFabricPrice: null,
        },
        'store',
      ),
      families: [shemagh],
    }
    expect(packageChoices(draft)).toEqual([
      { familyId: 'shemagh', productId: 's', branchId: 'store', quantity: 2 },
      { familyId: 'shemagh', productId: 'l', branchId: 'store', quantity: 1 },
      { familyId: 'shemagh', productId: 's', branchId: 'riffa', quantity: 1 },
    ])
  })

  it('starts a new package with a blank pick per piece', () => {
    const draft = createPackageDraft(
      {
        id: 'pack',
        name: 'Eid',
        price: 30,
        thobeCount: 0,
        isActive: true,
        minFabricPrice: null,
        maxFabricPrice: null,
        products: [
          { productId: 'cap', name: 'Cap', quantity: 1, unitPrice: 5 },
          {
            productId: null,
            familyId: 'shemagh',
            name: 'Shemagh',
            quantity: 2,
            unitPrice: 10,
            variants: [{ productId: 's', name: 'Shemagh S', unitPrice: 10 }],
          },
        ],
      },
      'store',
    )
    expect(draft.products).toEqual([
      { productId: 'cap', name: 'Cap', quantity: 1, branchId: 'store' },
    ])
    expect(draft.families[0].picks).toEqual([
      { productId: '', branchId: 'store' },
      { productId: '', branchId: 'store' },
    ])
  })

  it('puts a sold package’s sizes back as picks', () => {
    const restored = packageDraftFromEdit({
      key: 'k',
      originalPackageId: 'k',
      packageId: 'pack',
      name: 'Eid',
      price: 30,
      thobeCount: 0,
      products: [
        { productId: 'cap', name: 'Cap', quantity: 1, branchId: 'riffa' },
        {
          productId: 's',
          name: 'Shemagh S',
          quantity: 2,
          familyId: 'shemagh',
          branchId: 'store',
        },
        {
          productId: 's',
          name: 'Shemagh S',
          quantity: 1,
          familyId: 'shemagh',
          branchId: 'riffa',
        },
      ],
      families: [{ familyId: 'shemagh', name: 'Shemagh', variants: [] }],
      minFabricPrice: null,
      maxFabricPrice: null,
      keptMaterialIds: [],
    })
    expect(restored.products).toEqual([
      { productId: 'cap', name: 'Cap', quantity: 1, branchId: 'riffa' },
    ])
    expect(restored.families[0]).toMatchObject({
      quantity: 3,
      picks: [
        { productId: 's', branchId: 'store' },
        { productId: 's', branchId: 'store' },
        { productId: 's', branchId: 'riffa' },
      ],
    })
  })
})
