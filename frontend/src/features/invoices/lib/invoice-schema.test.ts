import { describe, expect, it } from 'vitest'
import { createEmptyMeasurement } from '@/features/customers/types/measurement-form'
import { invoiceCreateFormSchema, invoiceFormSchema } from './invoice-schema'
import {
  createEmptyCustomer,
  createEmptyGiftCardLine,
  createEmptyInvoiceForm,
  createEmptyOrder,
  createEmptyPayment,
  createEmptyProductLine,
  createEmptyRedemption,
} from '../types/invoice-form'
import type {
  InvoiceCustomerDraft,
  InvoiceFormValues,
} from '../types/invoice-form'

function validOrder() {
  return {
    ...createEmptyOrder(),
    materialId: 'mat-1',
    materialAmount: 2,
    materialLocationId: 'loc-1',
    productionLocationId: 'loc-1',
    price: 150,
  }
}

// Type and fit are the only required measurement fields, so a customer that
// is otherwise valid carries them — mirroring what the form's selects hold
// once picked.
function validMeasurement() {
  return { ...createEmptyMeasurement(), type: 'body', fit: 'medium' }
}

function validProductLine() {
  return {
    ...createEmptyProductLine('loc-1'),
    productId: 'prod-1',
    unitPrice: 40,
  }
}

function values(overrides: Partial<InvoiceFormValues> = {}): InvoiceFormValues {
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)
  return {
    ...createEmptyInvoiceForm(),
    expectedVatRate: 0.1,
    targetDate: tomorrow,
    issuingBranch: 'issuer',
    receivingBranch: 'pickup',
    customers: [],
    ...overrides,
  }
}

function firstErrorFor(input: InvoiceFormValues) {
  const result = invoiceFormSchema.safeParse(input)
  return result.success ? null : result.error.issues[0]
}

function baseValues(customers: InvoiceCustomerDraft[]): InvoiceFormValues {
  return values({ customers })
}

function firstError(customers: InvoiceCustomerDraft[]) {
  return firstErrorFor(baseValues(customers))
}

describe('invoiceCreateFormSchema payments', () => {
  function invoice(overrides: Partial<InvoiceFormValues> = {}) {
    return values({
      products: [validProductLine()],
      ...overrides,
    })
  }

  it('rejects an invoice with no payment entries', () => {
    const result = invoiceCreateFormSchema.safeParse(invoice({ payments: [] }))
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({ path: ['payments'] }),
      )
    }
  })

  it.each([1, 2])('rejects %s untouched payment entries', (count) => {
    const result = invoiceCreateFormSchema.safeParse(
      invoice({ payments: Array.from({ length: count }, createEmptyPayment) }),
    )
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: ['payments', 0, 'amount'] }),
          expect.objectContaining({ path: ['payments', 0, 'paymentType'] }),
        ]),
      )
    }
  })

  it.each([0, -1])('rejects a payment amount of %s', (amount) => {
    expect(
      invoiceCreateFormSchema.safeParse(
        invoice({
          payments: [{ ...createEmptyPayment(), amount, paymentType: 'cash' }],
        }),
      ).success,
    ).toBe(false)
  })

  it.each(['cash', 'card', 'benefit', 'coupon'] as const)(
    'accepts a positive %s payment with untouched extra entries',
    (paymentType) => {
      expect(
        invoiceCreateFormSchema.safeParse(
          invoice({
            payments: [
              createEmptyPayment(),
              { ...createEmptyPayment(), amount: 10, paymentType },
            ],
          }),
        ).success,
      ).toBe(true)
    },
  )

  it('requires a method for the opening payment', () => {
    const result = invoiceCreateFormSchema.safeParse(
      invoice({ payments: [{ ...createEmptyPayment(), amount: 10 }] }),
    )
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({ path: ['payments', 0, 'paymentType'] }),
      )
    }
  })

  it.each([10, 40])(
    'counts a gift-card payment of %s as opening tender',
    (amount) => {
      expect(
        invoiceCreateFormSchema.safeParse(
          invoice({
            redemptions: [{ ...createEmptyRedemption(), code: 'GC-1', amount }],
          }),
        ).success,
      ).toBe(true)
    },
  )

  it.each([
    { discount: 100, discountUnit: 'percent' as const },
    { discount: 40, discountUnit: 'amount' as const },
  ])('needs no payment when $discount $discountUnit covers it', (discount) => {
    for (const payments of [[], [createEmptyPayment()]]) {
      expect(
        invoiceCreateFormSchema.safeParse(invoice({ ...discount, payments }))
          .success,
      ).toBe(true)
    }
  })

  it('still needs a payment for delivery on a fully discounted sale', () => {
    const result = invoiceCreateFormSchema.safeParse(
      invoice({
        discount: 100,
        discountUnit: 'percent',
        collectionMethod: 'delivery',
        deliveryCharge: 3,
        payments: [],
      }),
    )
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ['payments'],
        message: expect.stringMatching(/at least one payment/i),
      }),
    ])
  })

  it('keeps existing unpaid invoices valid for editing', () => {
    expect(invoiceFormSchema.safeParse(invoice({ payments: [] })).success).toBe(
      true,
    )
  })
})

describe('invoiceFormSchema', () => {
  it('uses customer addresses without requiring a separate delivery-address field', () => {
    const input = values({
      collectionMethod: 'delivery',
      deliveryCharge: 3,
      products: [validProductLine()],
    })
    expect(firstErrorFor(input)).toBeNull()
    input.collectionMethod = 'pickup'
    expect(firstErrorFor(input)).toBeNull()
  })
  it('requires the issuing branch', () => {
    const issue = firstErrorFor(
      values({
        issuingBranch: '',
        products: [validProductLine()],
      }),
    )
    expect(issue?.path).toEqual(['issuingBranch'])
    expect(issue?.message).toMatch(/issuing branch/i)
  })
  it('requires a collection branch for orders collected by pickup only', () => {
    const line = {
      customers: [
        {
          ...createEmptyCustomer(),
          existingCustomerId: 'cust-1',
          measurement: validMeasurement(),
          orders: [validOrder()],
        },
      ],
      receivingBranch: '',
    }
    const issue = firstErrorFor(values(line))
    expect(issue?.path).toEqual(['receivingBranch'])
    expect(issue?.message).toMatch(/collection branch/i)
    expect(
      firstErrorFor(
        values({ ...line, collectionMethod: 'delivery', deliveryCharge: 3 }),
      ),
    ).toBeNull()
  })
  it('ignores the collection branch and target date without orders', () => {
    expect(
      firstErrorFor(
        values({
          products: [validProductLine()],
          receivingBranch: '',
          targetDate: '2020-01-01',
        }),
      ),
    ).toBeNull()
  })
  it('requires delivery pricing only for delivery invoices', () => {
    const input = values({
      collectionMethod: 'delivery',
      products: [validProductLine()],
    })
    expect(firstErrorFor(input)?.path).toEqual(['deliveryCharge'])
    input.deliveryCharge = 3
    expect(firstErrorFor(input)).toBeNull()
    input.collectionMethod = 'pickup'
    input.deliveryCharge = ''
    expect(firstErrorFor(input)).toBeNull()
  })
  it('requires a target date when any order is urgent', () => {
    const input = values({
      customers: [
        {
          ...createEmptyCustomer(),
          existingCustomerId: 'cust-1',
          measurement: validMeasurement(),
          orders: [{ ...validOrder(), urgentCharge: 10 }],
        },
      ],
    })
    const targetDate = input.targetDate
    input.targetDate = ''
    expect(firstErrorFor(input)).toBeNull()
    input.customers[0].orders[0].isUrgent = true
    const issue = firstErrorFor(input)
    expect(issue?.path).toEqual(['targetDate'])
    expect(issue?.message).toMatch(/target date.*urgent/i)
    input.targetDate = targetDate
    expect(firstErrorFor(input)).toBeNull()
  })
  it('requires resolved pricing for urgent orders and includes it in payment validation', () => {
    const input = values({
      customers: [
        {
          ...createEmptyCustomer(),
          existingCustomerId: 'cust-1',
          measurement: validMeasurement(),
          orders: [
            { ...validOrder(), price: 20, isUrgent: true, urgentCharge: 5 },
            { ...validOrder(), price: 20, isUrgent: true, urgentCharge: 5 },
          ],
        },
      ],
      payments: [{ ...createEmptyPayment(), amount: 50, paymentType: 'cash' }],
    })
    expect(firstErrorFor(input)).toBeNull()
    for (const urgentCharge of ['', 0, -1, 0.004] as const) {
      input.customers[0].orders[1].urgentCharge = urgentCharge
      const issue = firstErrorFor(input)
      expect(issue?.path).toEqual(['customers', 0, 'orders', 1, 'urgentCharge'])
      expect(issue?.message).toMatch(/urgent pricing/i)
    }
    input.customers[0].orders[1].urgentCharge = 5
    input.payments[0].amount = 51
    expect(firstErrorFor(input)?.path).toEqual(['payments'])
  })
  it('accepts customer fabric without an inventory material and requires its description', () => {
    const customer = {
      ...createEmptyCustomer(),
      existingCustomerId: 'cust-1',
      measurement: validMeasurement(),
      orders: [
        {
          ...validOrder(),
          materialSource: 'customer' as const,
          materialId: '',
          customerMaterialDescription: 'White linen',
        },
      ],
    }
    expect(firstError([customer])).toBeNull()
    customer.orders[0].customerMaterialDescription = '  '
    expect(firstError([customer])?.path).toEqual([
      'customers',
      0,
      'orders',
      0,
      'customerMaterialDescription',
    ])
  })

  it('accepts a blank tailoring price but rejects a nonpositive one', () => {
    const customer = {
      ...createEmptyCustomer(),
      existingCustomerId: 'cust-1',
      measurement: validMeasurement(),
      orders: [
        {
          ...validOrder(),
          materialSource: 'customer' as const,
          materialId: '',
          customerMaterialDescription: 'White linen',
          customerMaterialBasePrice: 22.5 as number | '',
        },
      ],
    }
    expect(firstError([customer])).toBeNull()
    customer.orders[0].customerMaterialBasePrice = ''
    expect(firstError([customer])).toBeNull()
    for (const invalid of [0, -1, 1.005]) {
      customer.orders[0].customerMaterialBasePrice = invalid
      const error = firstError([customer])
      expect(error?.message).toMatch(/tailoring price/i)
      expect(error?.path).toEqual([
        'customers',
        0,
        'orders',
        0,
        'customerMaterialBasePrice',
      ])
    }
  })

  it('rejects zero and negative fabric quantities for either source', () => {
    for (const materialSource of ['shop', 'customer'] as const) {
      for (const materialAmount of [0, -1, 0.001]) {
        const customer = {
          ...createEmptyCustomer(),
          existingCustomerId: 'cust-1',
          measurement: validMeasurement(),
          orders: [
            {
              ...validOrder(),
              materialSource,
              materialAmount,
              customerMaterialDescription: 'Linen',
            },
          ],
        }
        expect(firstError([customer])?.path).toEqual([
          'customers',
          0,
          'orders',
          0,
          'materialAmount',
        ])
      }
    }
  })

  it('passes without a target date', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      measurement: validMeasurement(),
      orders: [validOrder()],
    }
    expect(
      invoiceFormSchema.safeParse(
        values({ customers: [customer], targetDate: '' }),
      ).success,
    ).toBe(true)
  })

  it('rejects a malformed target date', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      orders: [validOrder()],
    }
    const error = firstErrorFor(
      values({ customers: [customer], targetDate: 'not-a-date' }),
    )
    expect(error?.message).toMatch(/valid date/i)
    expect(error?.path).toEqual(['targetDate'])
  })

  it('rejects a target date in the past', () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10)
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      measurement: validMeasurement(),
      orders: [validOrder()],
    }
    const error = firstErrorFor(
      values({ customers: [customer], targetDate: yesterday }),
    )
    expect(error?.message).toMatch(/in the future/i)
    expect(error?.path).toEqual(['targetDate'])
  })

  it('rejects today as a target date', () => {
    const today = new Date().toISOString().slice(0, 10)
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      measurement: validMeasurement(),
      orders: [validOrder()],
    }
    const error = firstErrorFor(
      values({ customers: [customer], targetDate: today }),
    )
    expect(error?.message).toMatch(/in the future/i)
    expect(error?.path).toEqual(['targetDate'])
  })

  it('passes for a target date tomorrow', () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10)
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      measurement: validMeasurement(),
      orders: [validOrder()],
    }
    expect(
      invoiceFormSchema.safeParse(
        values({ customers: [customer], targetDate: tomorrow }),
      ).success,
    ).toBe(true)
  })

  it('passes for a fully filled existing customer with a valid order', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      measurement: validMeasurement(),
      orders: [validOrder()],
    }
    expect(invoiceFormSchema.safeParse(baseValues([customer])).success).toBe(
      true,
    )
  })

  it('rejects an existing customer with no selection', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: '',
      orders: [validOrder()],
    }
    const error = firstError([customer])
    expect(error?.message).toMatch(/pick an existing customer/i)
    expect(error?.path).toEqual(['customers', 0, 'existingCustomerId'])
  })

  it('rejects a new customer with no name', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'new' as const,
      name: '',
      mobileNo: '+966501234567',
      orders: [validOrder()],
    }
    expect(firstError([customer])?.message).toMatch(/enter a full name/i)
  })

  it('rejects a new customer with no phone number', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'new' as const,
      name: 'Ahmed',
      mobileNo: '  ',
      orders: [validOrder()],
    }
    expect(firstError([customer])?.message).toMatch(/enter a phone number/i)
  })

  it('accepts a fully filled new customer', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'new' as const,
      name: 'Ahmed Al-Mansoori',
      mobileNo: '+966501234567',
      measurement: validMeasurement(),
      orders: [validOrder()],
    }
    expect(invoiceFormSchema.safeParse(baseValues([customer])).success).toBe(
      true,
    )
  })

  it('rejects an order with no material picked', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      orders: [{ ...createEmptyOrder(), materialAmount: 2, price: 150 }],
    }
    const error = firstError([customer])
    expect(error?.message).toMatch(/pick a material and quantity/i)
    expect(error?.path).toEqual(['customers', 0, 'orders', 0, 'materialId'])
  })

  it('rejects an order with no quantity entered', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      orders: [
        {
          ...createEmptyOrder(),
          materialId: 'mat-1',
          materialAmount: '',
          price: 150,
        },
      ],
    }
    expect(firstError([customer])?.message).toMatch(
      /pick a material and quantity/i,
    )
  })

  it('rejects an order with no price entered', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      orders: [
        {
          ...createEmptyOrder(),
          materialId: 'mat-1',
          materialAmount: 2,
          materialLocationId: 'loc-1',
          productionLocationId: 'loc-1',
        },
      ],
    }
    const error = firstError([customer])
    expect(error?.message).toMatch(/complete the material and design pricing/i)
    expect(error?.path).toEqual(['customers', 0, 'orders', 0, 'price'])
  })

  it('rejects an invoice with no lines of any kind', () => {
    const error = firstError([])
    expect(error?.message).toMatch(
      /at least one order, material, product, or gift card/i,
    )
    expect(error?.path).toEqual(['customers'])
  })

  it('accepts an invoice of only products, with no customer at all', () => {
    const input = values({
      products: [validProductLine()],
    })
    expect(firstErrorFor(input)).toBeNull()
  })

  it('accepts an invoice of only gift cards', () => {
    const input = values({
      giftCards: [
        {
          ...createEmptyGiftCardLine(),
          recipientPhone: '+97333112233',
          amount: 200,
        },
      ],
    })
    expect(firstErrorFor(input)).toBeNull()
  })

  it('requires a sold-from location on each product line', () => {
    const input = values({
      products: [validProductLine(), { ...validProductLine(), branchId: '' }],
    })
    const error = firstErrorFor(input)
    expect(error?.message).toMatch(/where this product is sold from/i)
    expect(error?.path).toEqual(['products', 1, 'branchId'])
  })

  it('requires a made-at location for each order', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      orders: [{ ...validOrder(), productionLocationId: '' }],
    }
    const error = firstError([customer])
    expect(error?.message).toMatch(/pick where this order is made/i)
    expect(error?.path).toEqual([
      'customers',
      0,
      'orders',
      0,
      'productionLocationId',
    ])
  })

  it('reports a made-at error independently per order', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      orders: [validOrder(), { ...validOrder(), productionLocationId: '' }],
    }
    const error = firstError([customer])
    expect(error?.path).toEqual([
      'customers',
      0,
      'orders',
      1,
      'productionLocationId',
    ])
  })

  it('rejects a product line with no product picked', () => {
    const input = values({
      products: [{ ...validProductLine(), productId: '' }],
    })
    const error = firstErrorFor(input)
    expect(error?.message).toMatch(/pick a product/i)
    expect(error?.path).toEqual(['products', 0, 'productId'])
  })

  it('rejects a product line with no unit price', () => {
    const input = values({
      products: [{ ...validProductLine(), unitPrice: '' }],
    })
    const error = firstErrorFor(input)
    expect(error?.message).toMatch(/enter a unit price/i)
    expect(error?.path).toEqual(['products', 0, 'unitPrice'])
  })

  it('rejects a gift card sold with no amount', () => {
    const input = values({
      giftCards: [
        {
          ...createEmptyGiftCardLine(),
          recipientPhone: '+97333112233',
          amount: '',
        },
      ],
    })
    const error = firstErrorFor(input)
    expect(error?.message).toMatch(/amount greater than 0/i)
    expect(error?.path).toEqual(['giftCards', 0, 'amount'])
  })

  it('rejects the same gift card applied twice, ignoring case and spacing', () => {
    const input = values({
      products: [validProductLine()],
      redemptions: [
        { ...createEmptyRedemption(), code: 'GC-1', amount: 20 },
        { ...createEmptyRedemption(), code: ' gc-1 ', amount: 10 },
      ],
    })
    const error = firstErrorFor(input)
    expect(error?.message).toMatch(/only be applied once/i)
    expect(error?.path).toEqual(['redemptions', 1, 'code'])
  })

  it('requires a payment type when a payment amount is entered', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      orders: [validOrder()],
    }
    const withPayment = {
      ...baseValues([customer]),
      payments: [{ ...createEmptyPayment(), amount: 100, paymentType: '' }],
    }
    const result = invoiceFormSchema.safeParse(withPayment)
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0]?.message).toMatch(
        /how this payment was made/i,
      )
      expect(result.error.issues[0]?.path).toEqual([
        'payments',
        0,
        'paymentType',
      ])
    }
  })

  it('accepts a payment once a payment type is picked', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      measurement: validMeasurement(),
      orders: [validOrder()],
    }
    const withPaymentType = {
      ...baseValues([customer]),
      payments: [
        { ...createEmptyPayment(), amount: 100, paymentType: 'cash' as const },
      ],
    }
    expect(invoiceFormSchema.safeParse(withPaymentType).success).toBe(true)
  })

  it('rejects payments covering more than the invoice total', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      measurement: validMeasurement(),
      orders: [validOrder()], // 150 gross
    }
    const overpaid = {
      ...baseValues([customer]),
      payments: [
        { ...createEmptyPayment(), amount: 200, paymentType: 'cash' as const },
      ],
    }
    const result = invoiceFormSchema.safeParse(overpaid)
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0]?.message).toMatch(
        /more than the invoice total/i,
      )
      expect(result.error.issues[0]?.path).toEqual(['payments'])
    }
  })

  it('reports the correct customer path in multi-customer invoices', () => {
    const good = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      measurement: validMeasurement(),
      orders: [validOrder()],
    }
    const bad = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: '',
      orders: [validOrder()],
    }
    const error = firstError([good, bad])
    expect(error?.path).toEqual(['customers', 1, 'existingCustomerId'])
  })

  it('rejects a measurement without a type', () => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      measurement: { ...validMeasurement(), type: '' },
      orders: [validOrder()],
    }
    const error = firstError([customer])
    expect(error?.message).toMatch(/measurement type/i)
    expect(error?.path).toEqual(['customers', 0, 'measurement', 'type'])
  })

  it.each(['', '   ', '\t\n', '\u2003'])('rejects a blank fit: %j', (fit) => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'new' as const,
      name: 'Ahmed',
      mobileNo: '+966501234567',
      measurement: { ...validMeasurement(), fit },
      orders: [validOrder()],
    }
    const error = firstError([customer])
    expect(error?.message).toMatch(/enter a fit/i)
    expect(error?.path).toEqual(['customers', 0, 'measurement', 'fit'])
  })

  it('rejects a measurement with an unknown type', () => {
    const badType = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      measurement: { ...validMeasurement(), type: 'shirt' },
      orders: [validOrder()],
    }
    expect(firstError([badType])?.path).toEqual([
      'customers',
      0,
      'measurement',
      'type',
    ])
  })

  it.each([
    'loose',
    'fit',
    'medium',
    'Slim with extra chest room',
    'واسع',
    '42',
    ' medium ',
  ])('accepts a custom fit: %s', (fit) => {
    const customer = {
      ...createEmptyCustomer(),
      mode: 'existing' as const,
      existingCustomerId: 'cust-1',
      measurement: { ...validMeasurement(), fit },
      orders: [validOrder()],
    }
    expect(firstError([customer])).toBeNull()
  })
})

describe('direct material sales', () => {
  const material = {
    key: 'material-1',
    materialId: 'mat-1',
    branchId: 'loc-1',
    quantity: 2.5,
    lineTotal: 27.5,
  }
  it('accepts material-only invoices without measurements or orders', () => {
    expect(
      invoiceFormSchema.safeParse(values({ materials: [material] })).success,
    ).toBe(true)
  })
  it('combines material sales with urgent tailoring and discounts', () => {
    const input = values({
      customers: [
        {
          ...createEmptyCustomer(),
          existingCustomerId: 'cust-1',
          measurement: validMeasurement(),
          orders: [{ ...validOrder(), isUrgent: true, urgentCharge: 5 }],
        },
      ],
      materials: [material],
      discount: 10,
      discountUnit: 'percent',
      payments: [{ key: 'p', amount: 164.75, paymentType: 'cash' }],
    })
    expect(invoiceFormSchema.safeParse(input).success).toBe(true)
    input.payments[0].amount = 164.76
    expect(firstErrorFor(input)?.path).toEqual(['payments'])
  })
  it('requires material and stock location selections', () => {
    for (const field of ['materialId', 'branchId'] as const) {
      const result = invoiceFormSchema.safeParse(
        values({ materials: [{ ...material, [field]: '' }] }),
      )
      expect(result.success).toBe(false)
      if (!result.success)
        expect(result.error.issues[0].path).toEqual(['materials', 0, field])
    }
  })
  it('rejects invalid quantities and prices', () => {
    const blankQuantity = firstErrorFor(
      values({ materials: [{ ...material, quantity: '' }] }),
    )
    expect(blankQuantity?.path).toEqual(['materials', 0, 'quantity'])
    expect(blankQuantity?.message).toBe('Enter a quantity of at least 0.01.')
    const blankPrice = firstErrorFor(
      values({ materials: [{ ...material, lineTotal: '' }] }),
    )
    expect(blankPrice?.path).toEqual(['materials', 0, 'lineTotal'])
    expect(blankPrice?.message).toBe('Enter a total price.')

    for (const quantity of [0, -1, '', Infinity, NaN, 0.001, 1.234] as const) {
      expect(
        invoiceFormSchema.safeParse(
          values({ materials: [{ ...material, quantity }] }),
        ).success,
      ).toBe(false)
    }
    for (const lineTotal of [-1, '', Infinity, NaN, 1.234] as const) {
      expect(
        invoiceFormSchema.safeParse(
          values({ materials: [{ ...material, lineTotal }] }),
        ).success,
      ).toBe(false)
    }
    expect(
      invoiceFormSchema.safeParse(
        values({ materials: [{ ...material, lineTotal: 0 }] }),
      ).success,
    ).toBe(true)
  })
  it('counts material totals when validating payments and allows mixed invoices', () => {
    const input = values({
      materials: [material],
      products: [validProductLine()],
      payments: [{ key: 'p', amount: 67.5, paymentType: 'cash' }],
    })
    expect(invoiceFormSchema.safeParse(input).success).toBe(true)
    input.payments[0].amount = 67.51
    expect(firstErrorFor(input)?.path).toEqual(['payments'])
  })
})

describe('invoice customer identity and duplicates', () => {
  const existing = (): InvoiceCustomerDraft => ({
    ...createEmptyCustomer(),
    mode: 'existing',
    existingCustomerId: 'cust-1',
    measurement: validMeasurement(),
    orders: [validOrder()],
  })
  const person = (
    name = 'Ahmed',
    mobileNo = '33112233',
  ): InvoiceCustomerDraft => ({
    ...existing(),
    mode: 'new',
    existingCustomerId: '',
    name,
    mobileNo,
  })
  function errors(customers: InvoiceCustomerDraft[]) {
    const result = invoiceFormSchema.safeParse(baseValues(customers))
    return result.success ? [] : result.error.issues
  }
  it.each([
    ['   ', '33112233', 'name'],
    ['Ahmed', '\t', 'mobileNo'],
  ])('rejects blank new-customer identity fields', (name, phone, field) => {
    expect(errors([person(name, phone)])[0].path).toEqual([
      'customers',
      0,
      field,
    ])
  })
  it('reports duplicate new customers on the later block after trimming', () => {
    const error = errors([person(), person(' Ahmed ', ' 33112233 ')])[0]
    expect(error.path).toEqual(['customers', 1, 'name'])
    expect(error.message).toContain('Customer 1')
    expect(error.message).toContain('Add their orders there')
  })
  it('allows different family members sharing a phone', () => {
    expect(errors([person(), person('Omar')])).toEqual([])
  })
  it('allows identical names with different phones', () => {
    expect(errors([person(), person('Ahmed', '33445566')])).toEqual([])
  })
  it('rejects repeated existing customers with identical measurements regardless of date', () => {
    const first = existing()
    const second = {
      ...existing(),
      measurement: { ...validMeasurement(), date: '2026-07-20' },
    }
    expect(errors([first, second])[0].path).toEqual([
      'customers',
      1,
      'existingCustomerId',
    ])
  })
  it('preserves separate measurement sets for an existing customer', () => {
    const second = {
      ...existing(),
      measurement: { ...validMeasurement(), fit: 'loose' },
    }
    expect(errors([existing(), second])).toEqual([])
  })
  it('allows different existing customers with the same measurements', () => {
    expect(
      errors([existing(), { ...existing(), existingCustomerId: 'cust-2' }]),
    ).toEqual([])
  })
})

describe('packages', () => {
  const item = {
    key: 'a',
    packageId: 'package-1',
    name: 'Eid',
    price: 30,
    thobeCount: 1,
    products: [
      { productId: 'prod-1', name: 'Ghutra', quantity: 1, branchId: 'store' },
    ],
    families: [],
    minFabricPrice: null,
    maxFabricPrice: null,
    keptMaterialIds: [],
  }
  const withThobe = (overrides: Partial<InvoiceFormValues> = {}) =>
    values({
      packages: [item],
      customers: [
        {
          ...createEmptyCustomer(),
          existingCustomerId: 'customer-1',
          measurement: validMeasurement(),
          orders: [{ ...validOrder(), packageKey: 'a' }],
        },
      ],
      ...overrides,
    })

  it('caps payments at the package price, not its contents', () => {
    const payment = { ...createEmptyPayment(), paymentType: 'cash' as const }
    expect(
      invoiceFormSchema.safeParse(
        withThobe({ payments: [{ ...payment, amount: 30 }] }),
      ).success,
    ).toBe(true)
    const issue = firstErrorFor(
      withThobe({ payments: [{ ...payment, amount: 31 }] }),
    )
    expect(issue?.path).toEqual(['payments'])
  })

  it('needs its thobes', () => {
    const issue = firstErrorFor(withThobe({ customers: [], payments: [] }))
    expect(issue?.message).toMatch(/includes 1 thobe, but 0/i)
    expect(issue?.path).toEqual(['packages', 0, 'thobeCount'])
  })

  it('needs a stock location for each product', () => {
    const issue = firstErrorFor(
      withThobe({
        packages: [
          { ...item, products: [{ ...item.products[0], branchId: '' }] },
        ],
        payments: [],
      }),
    )
    expect(issue?.message).toMatch(/where ghutra is sold from/i)
    expect(issue?.path).toEqual(['packages', 0, 'products', 0, 'branchId'])
  })

  it('needs a size and location for every piece of an "any size" item', () => {
    const family = {
      familyId: 'shemagh',
      name: 'Shemagh',
      quantity: 2,
      variants: [{ productId: 'shemagh-m', name: 'Shemagh M', unitPrice: 10 }],
      picks: [
        { productId: 'shemagh-m', branchId: 'store' },
        { productId: '', branchId: '' },
      ],
    }
    const issue = firstErrorFor(
      withThobe({
        packages: [{ ...item, products: [], families: [family] }],
        payments: [],
      }),
    )
    expect(issue?.message).toMatch(/pick a size of shemagh/i)
    const picks = ['packages', 0, 'families', 0, 'picks']
    expect(issue?.path).toEqual([...picks, 1, 'productId'])
    const unplaced = { productId: 'shemagh-m', branchId: '' }
    expect(
      firstErrorFor(
        withThobe({
          packages: [
            {
              ...item,
              products: [],
              families: [{ ...family, picks: [family.picks[0], unplaced] }],
            },
          ],
          payments: [],
        }),
      )?.path,
    ).toEqual([...picks, 1, 'branchId'])
    expect(
      invoiceFormSchema.safeParse(
        withThobe({
          packages: [
            {
              ...item,
              products: [],
              families: [
                { ...family, picks: [family.picks[0], family.picks[0]] },
              ],
            },
          ],
          payments: [],
        }),
      ).success,
    ).toBe(true)
  })

  it('needs shop fabric', () => {
    const input = withThobe({ payments: [] })
    input.customers[0].orders[0].materialSource = 'customer'
    const result = invoiceFormSchema.safeParse(input)
    expect(
      result.error?.issues.some((issue) => /shop fabric/i.test(issue.message)),
    ).toBe(true)
  })
})

describe('invoiceFormSchema new buyer', () => {
  function retail(overrides: Partial<InvoiceFormValues> = {}) {
    return values({
      products: [validProductLine()],
      buyerMode: 'new',
      ...overrides,
    })
  }

  it('asks for the new buyer’s name and phone', () => {
    const issue = firstErrorFor(retail())
    expect(issue?.message).toMatch(/full name/i)
    expect(issue?.path).toEqual(['newBuyer', 'name'])

    const noPhone = firstErrorFor(
      retail({ newBuyer: { name: 'Ali', mobileNo: ' ', address: '' } }),
    )
    expect(noPhone?.message).toMatch(/phone number/i)
    expect(noPhone?.path).toEqual(['newBuyer', 'mobileNo'])
  })

  it('accepts a complete new buyer', () => {
    expect(
      firstErrorFor(
        retail({
          newBuyer: { name: 'Ali', mobileNo: '33221100', address: '' },
        }),
      ),
    ).toBeNull()
  })

  it('ignores the hidden buyer fields once there is a customer block', () => {
    const block = {
      ...createEmptyCustomer(),
      existingCustomerId: 'cust-1',
      measurement: validMeasurement(),
      orders: [validOrder()],
    }
    expect(firstErrorFor(retail({ customers: [block] }))).toBeNull()
  })
})
