import { describe, expect, it } from 'vitest'
import {
  addPackageThobe,
  createPackageDraft,
  movePackageThobe,
  packageChoices,
  packageDraftFromEdit,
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
          {
            id: 'i1',
            productId: 'cap',
            name: 'Cap',
            quantity: 1,
            unitPrice: 5,
          },
          {
            id: 'i2',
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

describe('package choices between products', () => {
  const variants = [
    { productId: 'cap', name: 'Cap', unitPrice: 5 },
    { productId: 's', name: 'Shemagh S', unitPrice: 10 },
  ]
  const name = 'Cap or Shemagh (any size)'

  it('picks per piece and names the choice when sending it', () => {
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
          {
            id: 'choice',
            productId: null,
            familyId: null,
            options: [
              { productId: 'cap', familyId: null, name: 'Cap' },
              { productId: null, familyId: 'shemagh', name: 'Shemagh' },
            ],
            name,
            quantity: 2,
            unitPrice: null,
            variants,
          },
        ],
      },
      'store',
    )
    expect(draft.products).toEqual([])
    expect(draft.families).toEqual([
      {
        choiceId: 'choice',
        name,
        quantity: 2,
        variants,
        picks: [
          { productId: '', branchId: 'store' },
          { productId: '', branchId: 'store' },
        ],
      },
    ])
    draft.families[0].picks = [
      { productId: 'cap', branchId: 'store' },
      { productId: 'cap', branchId: 'riffa' },
    ]
    expect(packageChoices(draft)).toEqual([
      { choiceId: 'choice', productId: 'cap', branchId: 'store', quantity: 1 },
      { choiceId: 'choice', productId: 'cap', branchId: 'riffa', quantity: 1 },
    ])
  })

  it('puts a sold choice back as picks', () => {
    const restored = packageDraftFromEdit({
      key: 'k',
      originalPackageId: 'k',
      packageId: 'pack',
      name: 'Eid',
      price: 30,
      thobeCount: 0,
      products: [
        { productId: 'cap', name: 'Cap', quantity: 1, branchId: 'store' },
        {
          productId: 'cap',
          name: 'Cap',
          quantity: 2,
          choiceId: 'choice',
          branchId: 'riffa',
        },
      ],
      families: [],
      choices: [{ choiceId: 'choice', name, variants }],
      minFabricPrice: null,
      maxFabricPrice: null,
      keptMaterialIds: [],
    })
    expect(restored.products).toEqual([
      { productId: 'cap', name: 'Cap', quantity: 1, branchId: 'store' },
    ])
    expect(restored.families).toEqual([
      {
        choiceId: 'choice',
        name,
        quantity: 2,
        variants,
        picks: [
          { productId: 'cap', branchId: 'riffa' },
          { productId: 'cap', branchId: 'riffa' },
        ],
      },
    ])
  })
})
