import { describe, expect, it } from 'vitest'
import { invoicePayload } from './invoice-payload'
import { defaultGiftCardExpiry } from '@/features/gift-cards/lib/gift-card-expiry'
import {
  createEmptyInvoiceForm,
  createEmptyCustomer,
  createEmptyOrder,
  createEmptyGiftCardLine,
  createEmptyPayment,
} from '../types/invoice-form'

it('omits untouched extra entries while preserving the required payment', () => {
  const values = createEmptyInvoiceForm()
  values.payments.push({
    ...createEmptyPayment(),
    amount: 10,
    paymentType: 'cash',
  })
  expect(invoicePayload(values).payments).toEqual([
    { amount: 10, paymentType: 'cash' },
  ])
})

describe('invoice material payload', () => {
  it('keeps the issuing branch independent and sends only the selected fulfilment details', () => {
    const values = createEmptyInvoiceForm()
    values.issuingBranch = 'issuer'
    values.receivingBranch = 'pickup'
    expect(invoicePayload(values)).toMatchObject({
      issuingBranchId: 'issuer',
      branchId: 'pickup',
    })
    values.collectionMethod = 'delivery'
    values.deliveryCharge = 3
    expect(invoicePayload(values).expectedDeliveryCharge).toBe(3)
    expect(invoicePayload(values)).toMatchObject({
      issuingBranchId: 'issuer',
      branchId: null,
    })
    expect(invoicePayload(values)).not.toHaveProperty('deliveryAddress')
  })
  it('sends no collection branch or target date without orders', () => {
    const values = createEmptyInvoiceForm()
    values.receivingBranch = 'pickup'
    values.targetDate = '2030-01-01'
    expect(invoicePayload(values)).toMatchObject({
      branchId: 'pickup',
      targetDate: '2030-01-01',
    })
    values.customers = []
    expect(invoicePayload(values)).toMatchObject({
      branchId: null,
      targetDate: null,
    })
  })
  it('saves customer addresses, collection, and urgency and clears a regular surcharge', () => {
    const values = createEmptyInvoiceForm()
    values.customers[0].orders[0].isUrgent = true
    values.customers[0].orders[0].urgentCharge = 15
    values.collectionMethod = 'delivery'
    values.customers[0].mode = 'new'
    values.customers[0].name = '  Ahmed  '
    values.customers[0].mobileNo = '  33112233  '
    values.customers[0].address = '  Building 1, Road 2  '
    expect(invoicePayload(values)).toMatchObject({
      collectionMethod: 'delivery',
      customers: [
        {
          newCustomer: {
            name: 'Ahmed',
            mobileNo: '33112233',
            address: 'Building 1, Road 2',
          },
          orders: [{ isUrgent: true }],
        },
      ],
    })
    values.customers[0].orders[0].isUrgent = false
    expect(invoicePayload(values).customers[0].orders[0].isUrgent).toBe(false)
    expect(invoicePayload(values).customers[0].orders[0]).not.toHaveProperty(
      'urgentCharge',
    )
    expect(invoicePayload(values)).not.toHaveProperty('isUrgent')
    expect(invoicePayload(values)).not.toHaveProperty('urgentCharge')
  })

  it('includes gift card recipient details without requiring a manual code', () => {
    const values = createEmptyInvoiceForm()
    values.giftCards = [
      {
        ...createEmptyGiftCardLine(),
        amount: 50,
        boughtFor: ' Recipient ',
        recipientPhone: '+97333112233',
      },
    ]
    expect(invoicePayload(values).giftCards).toEqual([
      {
        code: '',
        amount: 50,
        boughtFor: 'Recipient',
        recipientPhone: '+97333112233',
        expiresOn: defaultGiftCardExpiry(),
      },
    ])
  })

  it('sends a cleared expiry as a card that never expires', () => {
    const values = createEmptyInvoiceForm()
    values.giftCards = [
      {
        ...createEmptyGiftCardLine(),
        amount: 50,
        recipientPhone: '+97333112233',
        expiresOn: '',
      },
    ]
    expect(invoicePayload(values).giftCards[0].expiresOn).toBeNull()
  })
  it('saves an order in several materials as consecutive orders of one design group', () => {
    const values = createEmptyInvoiceForm()
    const lead = { ...createEmptyOrder(), collar: 'round', materialId: 'white' }
    values.customers = [
      {
        ...createEmptyCustomer(),
        orders: [
          lead,
          { ...createEmptyOrder(), materialId: 'navy' },
          {
            ...createEmptyOrder(),
            collar: 'round',
            materialId: 'grey',
            linkedToKey: lead.key,
          },
        ],
      },
    ]
    const orders = invoicePayload(values).customers[0].orders
    expect(
      orders.map(({ materialId, designGroup }) => [materialId, designGroup]),
    ).toEqual([
      ['white', lead.key],
      ['grey', lead.key],
      ['navy', null],
    ])
    expect(orders[0]).not.toHaveProperty('linkedToKey')
  })

  it('sends only the details belonging to each material source', () => {
    const values = createEmptyInvoiceForm()
    values.customers = [
      {
        ...createEmptyCustomer(),
        orders: [
          {
            ...createEmptyOrder(),
            materialSource: 'customer',
            materialId: 'stale-id',
            customerMaterialDescription: '  White linen  ',
            customerMaterialBasePrice: 22.5,
            materialAmount: 3,
            price: 9999,
          },
          {
            ...createEmptyOrder(),
            materialId: 'shop-id',
            customerMaterialDescription: 'stale description',
            customerMaterialBasePrice: 22.5,
            materialAmount: 2,
          },
        ],
      },
    ]
    expect(invoicePayload(values).customers[0].orders).toEqual([
      expect.objectContaining({
        materialSource: 'customer',
        materialId: null,
        customerMaterialDescription: 'White linen',
        customerMaterialBasePrice: 22.5,
        materialAmount: 3,
      }),
      expect.objectContaining({
        materialSource: 'shop',
        materialId: 'shop-id',
        customerMaterialDescription: null,
        customerMaterialBasePrice: null,
        materialAmount: 2,
      }),
    ])
    const orders = invoicePayload(values).customers[0].orders
    expect(orders[0]).not.toHaveProperty('price')
    expect(orders[0]).not.toHaveProperty('customerBasePrice')
    expect(orders[1]).not.toHaveProperty('customerBasePrice')
  })
})

it('sends direct material sales without customer or order payloads', () => {
  const values = createEmptyInvoiceForm()
  values.customers = []
  values.materials = [
    {
      key: 'draft',
      materialId: 'mat-1',
      branchId: 'loc-1',
      quantity: 2.5,
      lineTotal: 27.5,
    },
  ]
  const payload = invoicePayload(values)
  expect(payload.customers).toEqual([])
  expect(payload.materials).toEqual([
    {
      originalItemId: null,
      materialId: 'mat-1',
      branchId: 'loc-1',
      quantity: 2.5,
      lineTotal: 27.5,
    },
  ])
})

describe('invoice buyer payload', () => {
  it('sends a new buyer to be created with the invoice', () => {
    const values = createEmptyInvoiceForm()
    values.customers = []
    values.customerId = 'stale'
    values.buyerMode = 'new'
    values.newBuyer = { name: ' Ali ', mobileNo: ' 33221100 ', address: '' }
    expect(invoicePayload(values)).toMatchObject({
      customerId: null,
      newCustomer: { name: 'Ali', mobileNo: '33221100', address: null },
    })
  })

  it('never creates a hidden buyer behind a customer block', () => {
    const values = createEmptyInvoiceForm()
    values.buyerMode = 'new'
    values.newBuyer = { name: 'Ali', mobileNo: '33221100', address: '' }
    const payload = invoicePayload(values)
    expect(payload).not.toHaveProperty('newCustomer')
    expect(payload.customerId).toBeNull()
  })

  it('sends a picked buyer by id', () => {
    const values = createEmptyInvoiceForm()
    values.customers = []
    values.customerId = 'cust-1'
    const payload = invoicePayload(values)
    expect(payload.customerId).toBe('cust-1')
    expect(payload).not.toHaveProperty('newCustomer')
  })
})
