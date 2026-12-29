import type { PackageVariant } from '@/features/packages/types/package'
import type { ReactFormExtendedApi } from '@tanstack/react-form'
import { createEmptyMeasurement } from '@/features/customers/types/measurement-form'
import type { MeasurementDraft } from '@/features/customers/types/measurement-form'
import { defaultGiftCardExpiry } from '@/features/gift-cards/lib/gift-card-expiry'
import type { DesignDefaults } from '../lib/design-slots'

export type CollectionMethod = 'delivery' | 'pickup'

export type CustomerMode = 'existing' | 'new'
export type PaymentType = 'benefit' | 'cash' | 'card' | 'coupon'
// A flat amount in the business currency, or a percentage of the subtotal —
// deliberately not tied to a specific currency code (see lib/currency.ts).
export type DiscountUnit = 'amount' | 'percent'

// A blank string means "not entered yet" for a numeric field, distinct from 0.
export type NumberInput = number | ''

/** A catalog package on this invoice, with the terms it is sold on. */
export interface InvoicePackageDraft {
  /** Ties its thobes to it, through `InvoiceOrderDraft.packageKey`. */
  key: string
  originalPackageId?: string
  packageId: string
  name: string
  price: number
  thobeCount: number
  /** Its exact products, each with the location it comes off. */
  products: Array<{
    productId: string
    name: string
    quantity: number
    branchId: string
  }>
  /** Its "any size of" items, with the size and location of each piece. */
  families: InvoicePackageFamilyDraft[]
  /** The normal-price range its thobe fabrics qualify by. */
  minFabricPrice: number | null
  maxFabricPrice: number | null
  /** Fabrics already on a saved sale, selectable whatever they cost now. */
  keptMaterialIds: string[]
}

/** An "any size of" item of a package on this invoice. */
export interface InvoicePackageFamilyDraft {
  familyId: string
  name: string
  quantity: number
  variants: PackageVariant[]
  picks: InvoicePackagePick[]
}

/** One piece of an "any size of" item; each is `''` until picked. */
export interface InvoicePackagePick {
  productId: string
  /** The location it comes off, which can differ per piece. */
  branchId: string
}

export interface InvoiceOrderDraft {
  key: string
  /** Set on a thobe sold as part of a package; the package price covers it. */
  packageKey?: string
  /**
   * Form-only: the order this one is another material of. It takes that
   * order's designs and is shown inside its card, but saves as an ordinary
   * order of its own — the API never sees the link.
   */
  linkedToKey?: string
  originalOrderId?: string
  originalPricing?: {
    inputs: Pick<
      InvoiceOrderDraft,
      | 'materialSource'
      | 'materialId'
      | 'customerMaterialBasePrice'
      | 'materialAmount'
      | 'thobeType'
      | 'fPocket'
      | 'sPocket'
      | 'collar'
      | 'sleeve'
      | 'patti'
      | 'emd'
      | 'isUrgent'
    >
    basePrice: number
    price: number
    urgentCharge: number
    /** Saved in a package, so `price` is its share of that package's price. */
    packaged?: boolean
  }

  thobeType: string
  fPocket: string
  sPocket: string
  collar: string
  sleeve: string
  patti: string
  emd: string
  moreDetails: string

  materialSource: 'shop' | 'customer' | 'unknown'
  customerMaterialDescription: string
  // Tailoring base for customer fabric, set by staff. Blank uses the
  // configured default.
  customerMaterialBasePrice: NumberInput
  materialId: string
  materialAmount: NumberInput
  // Shop stock source and production workshop are chosen independently.
  materialLocationId: string
  productionLocationId: string
  // Calculated preview; the backend calculates its own final price.
  price: NumberInput
  isUrgent: boolean
  urgentCharge: NumberInput
}

export interface InvoiceCustomerDraft {
  key: string
  mode: CustomerMode

  // mode: 'existing'
  existingCustomerId: string

  // mode: 'new'
  name: string
  mobileNo: string
  address: string

  measurement: MeasurementDraft
  orders: InvoiceOrderDraft[]
}

// A retail line. Unlike an order, a product is priced per unit and multiplied
// out, since products carry a list price the picker prefills.
export interface InvoiceProductDraft {
  key: string
  originalItemId?: string
  productId: string
  /** The location this line's stock comes off, which can differ per line. */
  branchId: string
  quantity: NumberInput
  unitPrice: NumberInput
}

// A direct material sale is priced for the whole quantity, VAT included.
export interface InvoiceMaterialDraft {
  key: string
  originalItemId?: string
  materialId: string
  branchId: string
  quantity: NumberInput
  lineTotal: NumberInput
}

export interface InvoiceGiftCardDraft {
  key: string
  code: string
  boughtFor: string
  recipientPhone: string
  amount: NumberInput
  // ISO date, or blank for a card that never expires.
  expiresOn: string
}

// A gift card spent on this invoice — tender, applied after VAT.
export interface GiftCardRedemptionDraft {
  key: string
  code: string
  amount: NumberInput
  /** Existing invoice tender may retain a code that has since been replaced. */
  originalCode?: string
  /** Preview only; the server resolves this from the card's sale invoice. */
  taxedAtIssue?: boolean
}

// One payment taken up front with the invoice. Later payments go through the
// collect endpoints or a till payment, so the form only ever carries the
// opening ones — usually zero or one row.
export interface PaymentDraft {
  key: string
  amount: NumberInput
  paymentType: PaymentType | ''
}

export interface NewBuyerDraft {
  name: string
  mobileNo: string
  address: string
}

export function createEmptyNewBuyer(): NewBuyerDraft {
  return { name: '', mobileNo: '', address: '' }
}

export interface InvoiceFormValues {
  deliveryCharge: NumberInput
  expectedVatRate: NumberInput
  collectionMethod: CollectionMethod
  // When the garment is promised for, if at all — blank means no committed
  // pickup. Required when any order is urgent. Staff-editable; the invoice's own
  // date is server-set at creation and never enters the form.
  targetDate: string
  receivingBranch: string
  issuingBranch: string
  // Who a sale with no tailoring orders is billed to; a tailoring invoice
  // finds its customer through the orders instead. Without one, the invoice
  // has nobody to be sent to.
  customerId: string
  // `new` creates the buyer from `newBuyer` when the invoice is saved, in
  // place of picking `customerId`. Only used while there are no customer
  // blocks, like `customerId`.
  buyerMode: CustomerMode
  newBuyer: NewBuyerDraft
  discount: NumberInput
  discountUnit: DiscountUnit
  payments: PaymentDraft[]
  customers: InvoiceCustomerDraft[]
  packages: InvoicePackageDraft[]
  products: InvoiceProductDraft[]
  materials: InvoiceMaterialDraft[]
  giftCards: InvoiceGiftCardDraft[]
  redemptions: GiftCardRedemptionDraft[]
}

// The validator generic slots are left as `any` — this form has no
// schema-level validators, only inline field checks, so pinning them down
// would just be 11 extra type params for no benefit.
export type InvoiceFormApi = ReactFormExtendedApi<
  InvoiceFormValues,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any
>

/** Fabric a new order starts with; staff adjust it per garment. */
export const DEFAULT_MATERIAL_METRES = 3

/** New orders start from the catalog's preselected designs, when set. */
export function createEmptyOrder(
  defaults: DesignDefaults = {},
): InvoiceOrderDraft {
  return {
    key: crypto.randomUUID(),
    thobeType: defaults.thobeType ?? '',
    fPocket: defaults.fPocket ?? '',
    sPocket: defaults.sPocket ?? '',
    collar: defaults.collar ?? '',
    sleeve: defaults.sleeve ?? '',
    patti: defaults.patti ?? '',
    emd: defaults.emd ?? '',
    moreDetails: '',
    materialSource: 'shop',
    customerMaterialDescription: '',
    customerMaterialBasePrice: '',
    materialId: '',
    materialAmount: DEFAULT_MATERIAL_METRES,
    materialLocationId: '',
    productionLocationId: '',
    price: '',
    isUrgent: false,
    urgentCharge: '',
  }
}

export function createEmptyCustomer(
  defaults: DesignDefaults = {},
): InvoiceCustomerDraft {
  return {
    key: crypto.randomUUID(),
    mode: 'existing',
    existingCustomerId: '',
    name: '',
    mobileNo: '',
    address: '',
    measurement: createEmptyMeasurement(),
    orders: [createEmptyOrder(defaults)],
  }
}

// The form page and the schema tests both build from here, so a new field
// can't be added to InvoiceFormValues without both picking it up.
export function createEmptyInvoiceForm(
  defaults: DesignDefaults = {},
): InvoiceFormValues {
  return {
    deliveryCharge: '',
    expectedVatRate: '',
    // Blank: a target date is promised explicitly, not assumed. The form
    // never records when the invoice was opened (the backend stamps that
    // itself).
    targetDate: '',
    collectionMethod: 'pickup',
    receivingBranch: '',
    issuingBranch: '',
    customerId: '',
    buyerMode: 'existing',
    newBuyer: createEmptyNewBuyer(),
    discount: '',
    discountUnit: 'amount',
    // Start with one visible entry. Creation needs a completed payment or
    // gift-card redemption; untouched extra entries are omitted on save.
    payments: [createEmptyPayment()],
    customers: [createEmptyCustomer(defaults)],
    packages: [],
    products: [],
    materials: [],
    giftCards: [],
    redemptions: [],
  }
}

export function createEmptyPayment(): PaymentDraft {
  return {
    key: crypto.randomUUID(),
    amount: '',
    paymentType: '',
  }
}

export function createEmptyProductLine(branchId = ''): InvoiceProductDraft {
  return {
    key: crypto.randomUUID(),
    productId: '',
    branchId,
    quantity: 1,
    unitPrice: '',
  }
}

export function createEmptyGiftCardLine(): InvoiceGiftCardDraft {
  return {
    key: crypto.randomUUID(),
    code: '',
    boughtFor: '',
    recipientPhone: '',
    amount: '',
    expiresOn: defaultGiftCardExpiry(),
  }
}

export function createEmptyRedemption(): GiftCardRedemptionDraft {
  return {
    key: crypto.randomUUID(),
    code: '',
    amount: '',
  }
}

export function createEmptyMaterialLine(): InvoiceMaterialDraft {
  return {
    key: crypto.randomUUID(),
    materialId: '',
    branchId: '',
    quantity: 1,
    lineTotal: '',
  }
}
