import { z } from 'zod'
import { recipientPhoneSchema } from '@/features/gift-cards/lib/gift-card-schema'
import { customerIdentitySchema } from '@/features/customers/lib/customer-schema'
import { measurementPayload } from '@/features/customers/hooks/use-create-customer'
import { isMoney } from '@/lib/money'
import type { InvoiceOrderDraft } from '../types/invoice-form'
import { preservesOriginalOrderPricing } from './garment-pricing'
import type { MeasurementDraft } from '@/features/customers/types/measurement-form'
import { MEASUREMENT_TYPES } from '@/features/customers/types/measurement-form'
import {
  computeGiftCardLineTotal,
  computeInvoiceTotals,
  computeOrderLineTotal,
  computePackageTotal,
  computeUrgentCharges,
  computeProductLineTotal,
  computeRedemptionTotal,
  computePrepaidTotal,
} from './invoice-pricing'

// A blank string means "not entered yet" — mirrors NumberInput in
// types/invoice-form.ts.
const numberInputSchema = z.union([z.number(), z.literal('')])

// Numeric and text measurement fields have no validation rules — every one
// is optional free text/numbers — so there's nothing for zod to check there
// and `z.custom` keeps the real MeasurementDraft type flowing through without
// enumerating them. The record-level type and fit are required instead,
// checked in customerDraftSchema's superRefine below.
const measurementDraftSchema = z.custom<MeasurementDraft>()

const MEASUREMENT_TYPE_VALUES = MEASUREMENT_TYPES as readonly string[]

/** Validate order details, retaining unknown fabric only with unchanged saved pricing. */
export const orderDraftSchema = z
  .object({
    key: z.string(),
    packageKey: z.string().optional(),
    originalOrderId: z.string().optional(),
    originalPricing: z
      .custom<NonNullable<InvoiceOrderDraft['originalPricing']>>()
      .optional(),
    thobeType: z.string(),
    fPocket: z.string(),
    sPocket: z.string(),
    collar: z.string(),
    sleeve: z.string(),
    patti: z.string(),
    emd: z.string(),
    moreDetails: z.string(),
    materialSource: z.enum(['shop', 'customer', 'unknown']),
    customerMaterialDescription: z.string(),
    customerMaterialBasePrice: numberInputSchema,
    materialId: z.string(),
    materialAmount: numberInputSchema,
    materialLocationId: z.string(),
    productionLocationId: z.string(),
    price: numberInputSchema,
    isUrgent: z.boolean(),
    urgentCharge: numberInputSchema,
  })
  .superRefine((order, ctx) => {
    if (
      order.materialSource === 'unknown' &&
      (!preservesOriginalOrderPricing(order) ||
        order.materialId ||
        order.materialLocationId ||
        order.customerMaterialDescription.trim())
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Choose the material before changing this order’s fabric or pricing.',
        path: ['materialSource'],
      })
    }
    if (
      order.materialSource === 'shop' &&
      (!order.materialId || order.materialAmount === '')
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Pick a material and quantity.',
        path: ['materialId'],
      })
    }
    if (
      order.materialSource === 'customer' &&
      !order.customerMaterialDescription.trim()
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Describe the customer material.',
        path: ['customerMaterialDescription'],
      })
    }
    if (
      order.materialSource === 'customer' &&
      order.customerMaterialBasePrice !== '' &&
      (!isMoney(order.customerMaterialBasePrice) ||
        order.customerMaterialBasePrice <= 0)
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Enter a tailoring price above zero with at most two decimal places.',
        path: ['customerMaterialBasePrice'],
      })
    }
    if (
      order.materialAmount === '' ||
      !isMoney(order.materialAmount) ||
      order.materialAmount < 0.01
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Enter a quantity of at least 0.01 with at most two decimal places.',
        path: ['materialAmount'],
      })
    }
    if (order.materialSource === 'shop' && !order.materialLocationId) {
      ctx.addIssue({
        code: 'custom',
        message: 'Pick where this material comes from.',
        path: ['materialLocationId'],
      })
    }
    if (!order.productionLocationId) {
      ctx.addIssue({
        code: 'custom',
        message: 'Pick where this order is made.',
        path: ['productionLocationId'],
      })
    }
    if (
      order.price === '' ||
      !Number.isFinite(order.price) ||
      order.price < 0
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Complete the material and design pricing.',
        path: ['price'],
      })
    }
  })

const customerDraftSchema = z
  .object({
    key: z.string(),
    mode: z.enum(['existing', 'new']),
    existingCustomerId: z.string(),
    name: z.string(),
    mobileNo: z.string(),
    address: z.string(),
    measurement: measurementDraftSchema,
    orders: z.array(orderDraftSchema).min(1, 'Add at least one order.'),
  })
  .superRefine((customer, ctx) => {
    if (customer.mode === 'existing') {
      if (!customer.existingCustomerId) {
        ctx.addIssue({
          code: 'custom',
          message: 'Pick an existing customer or switch to "+ New Customer".',
          path: ['existingCustomerId'],
        })
      }
    } else {
      const identity = customerIdentitySchema.safeParse(customer)
      if (!identity.success) {
        identity.error.issues.forEach((issue) =>
          ctx.addIssue({
            code: 'custom',
            path: issue.path,
            message: issue.message,
          }),
        )
      }
    }

    // Type and fit describe the measurement record itself, so they are the
    // only measurement fields the form requires — a legacy snapshot predates
    // them and arrives blank, to be entered before saving. Checked for both
    // new and existing customers, after the identity checks above so those
    // keep reporting first: either block writes a snapshot.
    if (!MEASUREMENT_TYPE_VALUES.includes(customer.measurement.type)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Pick a measurement type.',
        path: ['measurement', 'type'],
      })
    }
    if (!customer.measurement.fit.trim()) {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter a fit.',
        path: ['measurement', 'fit'],
      })
    }
  })

// No `.min(1)` any more: an invoice may consist entirely of products or gift
// cards. The "at least one line" rule moved to the top-level superRefine.
const customersArraySchema = z.array(customerDraftSchema)

const productLineDraftSchema = z
  .object({
    key: z.string(),
    productId: z.string(),
    quantity: numberInputSchema,
    unitPrice: numberInputSchema,
  })
  .superRefine((line, ctx) => {
    if (!line.productId) {
      ctx.addIssue({
        code: 'custom',
        message: 'Pick a product.',
        path: ['productId'],
      })
    }
    if (line.quantity === '' || line.quantity <= 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter a quantity greater than 0.',
        path: ['quantity'],
      })
    }
    if (line.unitPrice === '') {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter a unit price.',
        path: ['unitPrice'],
      })
    }
  })

const giftCardLineDraftSchema = z
  .object({
    key: z.string(),
    code: z.string(),
    boughtFor: z.string(),
    recipientPhone: recipientPhoneSchema,
    amount: numberInputSchema,
    expiresOn: z.string(),
  })
  .superRefine((line, ctx) => {
    if (line.amount === '' || line.amount <= 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter an amount greater than 0.',
        path: ['amount'],
      })
    }
  })

const redemptionDraftSchema = z
  .object({
    key: z.string(),
    code: z.string(),
    amount: numberInputSchema,
    originalCode: z.string().optional(),
    taxedAtIssue: z.boolean().optional(),
  })
  .superRefine((redemption, ctx) => {
    if (!redemption.code.trim()) {
      ctx.addIssue({
        code: 'custom',
        message: 'Pick a gift card.',
        path: ['code'],
      })
    }
    if (redemption.amount === '' || redemption.amount <= 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter an amount greater than 0.',
        path: ['amount'],
      })
    }
  })

// One payment taken up front with the invoice. The amount has to be positive
// and the method named — a row with neither is an untouched blank the form
// tolerates until it is filled or removed.
const paymentDraftSchema = z
  .object({
    key: z.string(),
    amount: numberInputSchema,
    paymentType: z.enum(['benefit', 'cash', 'card', 'coupon', '']),
  })
  .superRefine((payment, ctx) => {
    if (payment.amount === '' && !payment.paymentType) return
    if (payment.amount === '' || payment.amount <= 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter an amount greater than 0.',
        path: ['amount'],
      })
    }
    if (!payment.paymentType) {
      ctx.addIssue({
        code: 'custom',
        message: 'Pick how this payment was made.',
        path: ['paymentType'],
      })
    }
  })

/** Validate invoice lines and cross-field tender limits before submitting a draft. */
export const invoiceFormSchema = z
  .object({
    // The promised delivery date, if one was promised at all. Blank means
    // no committed pickup; the invoice's own date is server-set and never
    // validated here. The picker only writes valid ISO dates, so this
    // just guards against a malformed string.
    targetDate: z
      .string()
      .refine((value) => value === '' || !Number.isNaN(Date.parse(value)), {
        message: 'Enter a valid date.',
      })
      .refine(
        (value) => {
          if (value === '') return true
          const [year, month, day] = value.split('-').map(Number)
          const chosen = new Date(year, month - 1, day)
          const today = new Date()
          today.setHours(0, 0, 0, 0)
          return chosen > today
        },
        {
          message: 'The target date must be in the future.',
        },
      ),
    receivingBranch: z.string(),
    issuingBranch: z.string().min(1, 'Pick the issuing branch.'),
    expectedVatRate: z
      .number()
      .finite()
      .min(0)
      .max(1, 'VAT pricing is unavailable. Reload to try again.'),
    deliveryCharge: numberInputSchema,
    collectionMethod: z.enum(['delivery', 'pickup']),
    customerId: z.string(),
    productBranch: z.string(),
    discount: numberInputSchema,
    discountUnit: z.enum(['amount', 'percent']),
    payments: z.array(paymentDraftSchema),
    customers: customersArraySchema,
    packages: z.array(
      z.object({
        key: z.string(),
        originalPackageId: z.string().optional(),
        packageId: z.string(),
        name: z.string(),
        price: z.number(),
        thobeCount: z.number(),
        branchId: z.string(),
        products: z.array(
          z.object({
            productId: z.string(),
            name: z.string(),
            quantity: z.number(),
          }),
        ),
        families: z.array(
          z.object({
            familyId: z.string(),
            name: z.string(),
            quantity: z.number(),
            variants: z.array(
              z.object({
                productId: z.string(),
                name: z.string(),
                unitPrice: z.number(),
              }),
            ),
            picks: z.array(z.string()),
          }),
        ),
        minFabricPrice: z.number().nullable(),
        maxFabricPrice: z.number().nullable(),
        keptMaterialIds: z.array(z.string()),
      }),
    ),
    products: z.array(productLineDraftSchema),
    materials: z.array(
      z.object({
        key: z.string(),
        materialId: z.string().min(1, 'Pick a material.'),
        branchId: z.string().min(1, 'Pick where this material is sold from.'),
        quantity: z
          .number({ error: 'Enter a quantity of at least 0.01.' })
          .finite()
          .min(0.01, 'Enter a quantity of at least 0.01.')
          .refine(
            (n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-7,
            'Use at most two decimal places.',
          ),
        unitPrice: z
          .number({ error: 'Enter a unit price.' })
          .finite()
          .min(0, 'Enter a nonnegative price.')
          .refine(
            (n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-7,
            'Use at most two decimal places.',
          ),
      }),
    ),
    giftCards: z.array(giftCardLineDraftSchema),
    redemptions: z.array(redemptionDraftSchema),
  })
  .superRefine((value, ctx) => {
    // A pickup invoice has to say where the customer collects the order;
    // delivery uses the customer's address and leaves this branch blank.
    if (value.collectionMethod === 'pickup' && !value.receivingBranch.trim()) {
      ctx.addIssue({
        code: 'custom',
        message: 'Pick the collection branch.',
        path: ['receivingBranch'],
      })
    }
    value.customers.forEach((customer, customerIndex) => {
      customer.orders.forEach((order, orderIndex) => {
        if (
          order.isUrgent &&
          (order.urgentCharge === '' ||
            !Number.isFinite(order.urgentCharge) ||
            Math.round(order.urgentCharge * 100) <= 0)
        ) {
          ctx.addIssue({
            code: 'custom',
            message: 'Urgent pricing is unavailable for this order.',
            path: [
              'customers',
              customerIndex,
              'orders',
              orderIndex,
              'urgentCharge',
            ],
          })
        }
      })
    })
    const hasUrgentOrders = value.customers.some((customer) =>
      customer.orders.some((order) => order.isUrgent),
    )
    if (hasUrgentOrders && !value.targetDate) {
      ctx.addIssue({
        code: 'custom',
        message: 'Pick a target date for urgent orders.',
        path: ['targetDate'],
      })
    }
    const hasOrders = value.customers.some(
      (customer) => customer.orders.length > 0,
    )
    value.packages.forEach((item, index) => {
      if ((item.products.length || item.families.length) && !item.branchId) {
        ctx.addIssue({
          code: 'custom',
          message: 'Pick where this package’s products come from.',
          path: ['packages', index, 'branchId'],
        })
      }
      item.families.forEach((family, familyIndex) => {
        family.picks.forEach((pick, pickIndex) => {
          if (pick) return
          ctx.addIssue({
            code: 'custom',
            message: `Pick a size of ${family.name}.`,
            path: [
              'packages',
              index,
              'families',
              familyIndex,
              'picks',
              pickIndex,
            ],
          })
        })
      })
      let thobes = 0
      value.customers.forEach((customer, customerIndex) => {
        customer.orders.forEach((order, orderIndex) => {
          if (order.packageKey !== item.key) return
          thobes += 1
          if (order.materialSource !== 'shop') {
            ctx.addIssue({
              code: 'custom',
              message: `${item.name} thobes use shop fabric.`,
              path: [
                'customers',
                customerIndex,
                'orders',
                orderIndex,
                'materialId',
              ],
            })
          }
        })
      })
      if (thobes !== item.thobeCount) {
        ctx.addIssue({
          code: 'custom',
          message: `${item.name} includes ${item.thobeCount} ${item.thobeCount === 1 ? 'thobe' : 'thobes'}, but ${thobes} ${thobes === 1 ? 'was' : 'were'} added.`,
          path: ['packages', index, 'thobeCount'],
        })
      }
    })

    if (
      !hasOrders &&
      !value.packages.length &&
      !value.products.length &&
      !value.giftCards.length &&
      !value.materials.length
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Add at least one order, material, product, or gift card.',
        path: ['customers'],
      })
    }

    const newCustomers = new Map<string, number>()
    const existingCustomers = new Map<string, number>()
    value.customers.forEach((customer, index) => {
      let key: string
      let seen: Map<string, number>
      let field: string
      if (customer.mode === 'new') {
        if (!customer.name.trim() || !customer.mobileNo.trim()) return
        key = JSON.stringify([customer.name.trim(), customer.mobileNo.trim()])
        seen = newCustomers
        field = 'name'
      } else {
        if (!customer.existingCustomerId) return
        // Dates do not distinguish measurements on the server either.
        const measurement = measurementPayload(customer.measurement)
        key = JSON.stringify([
          customer.existingCustomerId,
          { ...measurement, date: null },
        ])
        seen = existingCustomers
        field = 'existingCustomerId'
      }
      const first = seen.get(key)
      if (first === undefined) {
        seen.set(key, index)
      } else {
        ctx.addIssue({
          code: 'custom',
          message: `Already entered as Customer ${first + 1}. Add their orders there instead.`,
          path: ['customers', index, field],
        })
      }
    })

    // Product stock is held per location, so a sale has to name one.
    if (value.products.length && !value.productBranch) {
      ctx.addIssue({
        code: 'custom',
        message: 'Pick the location these products are sold from.',
        path: ['productBranch'],
      })
    }

    const seenCodes = new Set<string>()
    value.redemptions.forEach((redemption, index) => {
      const code = redemption.code.trim().toUpperCase()
      if (!code || !seenCodes.has(code)) {
        seenCodes.add(code)
        return
      }

      ctx.addIssue({
        code: 'custom',
        message: 'Each gift card can only be applied once.',
        path: ['redemptions', index, 'code'],
      })
    })

    // Up-front payments are capped at what the invoice charges — the same
    // rule the backend enforces. Recomputed here from the drafts with the
    // shared pricing math so the form and the server can't disagree.
    const orderTotal = value.customers.reduce(
      (sum, customer) =>
        sum +
        customer.orders.reduce(
          (s, order) => s + computeOrderLineTotal(order),
          0,
        ),
      computePackageTotal(value.packages),
    )
    if (
      value.collectionMethod === 'delivery' &&
      (typeof value.deliveryCharge !== 'number' ||
        !Number.isFinite(value.deliveryCharge) ||
        value.deliveryCharge < 0)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['deliveryCharge'],
        message: 'Delivery pricing is unavailable. Reload to try again.',
      })
    }
    const totals = computeInvoiceTotals({
      vatRate: value.expectedVatRate,
      orderTotal,
      productTotal: [...value.products, ...value.materials].reduce(
        (sum, line) => sum + computeProductLineTotal(line),
        0,
      ),
      giftCardSales: value.giftCards.reduce(
        (sum, line) => sum + computeGiftCardLineTotal(line),
        0,
      ),
      discount: value.discount === '' ? 0 : value.discount,
      discountUnit: value.discountUnit,
      urgentCharge: computeUrgentCharges(value.customers),
      deliveryCharge:
        value.collectionMethod === 'delivery' &&
        typeof value.deliveryCharge === 'number'
          ? value.deliveryCharge
          : 0,
      redeemed: value.redemptions.reduce(
        (sum, redemption) => sum + computeRedemptionTotal(redemption),
        0,
      ),
      prepaidAmount: computePrepaidTotal(value.redemptions),
      paid: value.payments.reduce(
        (sum, payment) =>
          sum + (payment.amount === '' ? 0 : Math.max(payment.amount, 0)),
        0,
      ),
    })
    if (totals.paid - (totals.total - totals.redeemed) > 1e-9) {
      ctx.addIssue({
        code: 'custom',
        message: 'Payments cover more than the invoice total.',
        path: ['payments'],
      })
    }
  })

/** What the draft comes to, including urgent charges in the discount base. */
function draftTotal(value: z.input<typeof invoiceFormSchema>): number {
  const orderTotal = value.customers.reduce(
    (sum, customer) =>
      sum +
      customer.orders.reduce((s, order) => s + computeOrderLineTotal(order), 0),
    0,
  )
  return computeInvoiceTotals({
    vatRate: value.expectedVatRate,
    orderTotal,
    productTotal: [...value.products, ...value.materials].reduce(
      (sum, line) => sum + computeProductLineTotal(line),
      0,
    ),
    giftCardSales: value.giftCards.reduce(
      (sum, line) => sum + computeGiftCardLineTotal(line),
      0,
    ),
    discount: value.discount === '' ? 0 : value.discount,
    discountUnit: value.discountUnit,
    urgentCharge: computeUrgentCharges(value.customers),
    deliveryCharge:
      value.collectionMethod === 'delivery' &&
      typeof value.deliveryCharge === 'number'
        ? value.deliveryCharge
        : 0,
    redeemed: value.redemptions.reduce(
      (sum, redemption) => sum + computeRedemptionTotal(redemption),
      0,
    ),
    prepaidAmount: computePrepaidTotal(value.redemptions),
    paid: value.payments.reduce(
      (sum, payment) =>
        sum + (payment.amount === '' ? 0 : Math.max(payment.amount, 0)),
      0,
    ),
  }).total
}

/**
 * Creation requires opening tender unless the invoice comes to nothing at all;
 * edits validate the existing ledger instead.
 */
export const invoiceCreateFormSchema = invoiceFormSchema.superRefine(
  (value, ctx) => {
    // A fully discounted invoice has no balance to settle, so no advance is due.
    if (draftTotal(value) === 0) return

    const hasPayment = value.payments.some(
      (payment) =>
        payment.amount !== '' &&
        payment.amount > 0 &&
        payment.paymentType !== '',
    )
    const hasGiftCardPayment = value.redemptions.some(
      (redemption) =>
        redemption.amount !== '' &&
        redemption.amount > 0 &&
        redemption.code.trim() !== '',
    )
    if (hasPayment || hasGiftCardPayment) return

    if (!value.payments.length) {
      ctx.addIssue({
        code: 'custom',
        message: 'Add at least one payment.',
        path: ['payments'],
      })
    } else if (
      value.payments.every(
        (payment) => payment.amount === '' && payment.paymentType === '',
      )
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter an amount greater than 0.',
        path: ['payments', 0, 'amount'],
      })
      ctx.addIssue({
        code: 'custom',
        message: 'Pick how this payment was made.',
        path: ['payments', 0, 'paymentType'],
      })
    }
  },
)
