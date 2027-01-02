import { ordersForSaving } from './order-materials'
import { measurementPayload } from '@/features/customers/hooks/use-create-customer'
import { hasOrders } from './has-orders'
import { packageChoices } from './invoice-packages'
import type {
  GiftCardRedemptionDraft,
  InvoiceCustomerDraft,
  InvoiceFormValues,
  InvoiceGiftCardDraft,
  InvoiceOrderDraft,
  InvoiceProductDraft,
  NumberInput,
} from '../types/invoice-form'

export interface CreatedInvoice {
  id: string
  totalPrice: number
  giftCardRedeemed: number
  giftCards: Array<{ id: string; code: string }>
}

function numberOrZero(value: NumberInput): number {
  return value === '' ? 0 : value
}

// Segmented options left unpicked are blank strings; the backend stores those
// as null.
function blankToNull(value: string): string | null {
  return value === '' ? null : value
}

function orderPayload(order: InvoiceOrderDraft, designGroup: string | null) {
  return {
    originalOrderId: order.originalOrderId ?? null,
    packageKey: order.packageKey ?? null,
    materialSource: order.materialSource,
    materialId: order.materialSource === 'shop' ? order.materialId : null,
    customerMaterialDescription:
      order.materialSource === 'customer'
        ? order.customerMaterialDescription.trim()
        : null,
    customerMaterialBasePrice:
      order.materialSource === 'customer' &&
      order.customerMaterialBasePrice !== ''
        ? order.customerMaterialBasePrice
        : null,
    materialAmount: numberOrZero(order.materialAmount),
    materialLocationId:
      order.materialSource === 'shop' ? order.materialLocationId : null,
    productionLocationId: order.productionLocationId,
    isUrgent: order.isUrgent,
    thobeType: blankToNull(order.thobeType),
    fPocket: blankToNull(order.fPocket),
    sPocket: blankToNull(order.sPocket),
    collar: blankToNull(order.collar),
    sleeve: blankToNull(order.sleeve),
    patti: blankToNull(order.patti),
    emd: blankToNull(order.emd),
    moreDetails: blankToNull(order.moreDetails),
    designGroup,
  }
}

function customerPayload(customer: InvoiceCustomerDraft) {
  return {
    existingCustomerId:
      customer.mode === 'existing' ? customer.existingCustomerId : null,
    newCustomer:
      customer.mode === 'new'
        ? {
            name: customer.name.trim(),
            mobileNo: customer.mobileNo.trim(),
            address: customer.address.trim(),
          }
        : null,
    measurement: measurementPayload(customer.measurement),
    orders: ordersForSaving(customer.orders).map(({ order, designGroup }) =>
      orderPayload(order, designGroup),
    ),
  }
}

function productPayload(line: InvoiceProductDraft) {
  return {
    originalItemId: line.originalItemId ?? null,
    productId: line.productId,
    quantity: numberOrZero(line.quantity),
    unitPrice: numberOrZero(line.unitPrice),
    branchId: line.branchId,
  }
}

function giftCardPayload(line: InvoiceGiftCardDraft) {
  return {
    code: line.code,
    amount: numberOrZero(line.amount),
    boughtFor: blankToNull(line.boughtFor.trim()),
    recipientPhone: line.recipientPhone,
    expiresOn: blankToNull(line.expiresOn),
  }
}

function redemptionPayload(redemption: GiftCardRedemptionDraft) {
  return {
    code: redemption.code,
    amount: numberOrZero(redemption.amount),
  }
}

/** Serialize an invoice draft for creation or replacement, including the quoted delivery fee. */
function buyerPayload(values: InvoiceFormValues) {
  if (values.buyerMode === 'new') {
    return values.customers.length === 0
      ? {
          customerId: null,
          newCustomer: {
            name: values.newBuyer.name.trim(),
            mobileNo: values.newBuyer.mobileNo.trim(),
            address: values.newBuyer.address.trim() || null,
          },
        }
      : { customerId: null }
  }
  return { customerId: values.customerId || null }
}

export function invoicePayload(values: InvoiceFormValues) {
  return {
    expectedVatRate: values.expectedVatRate,
    expectedDeliveryCharge:
      values.collectionMethod === 'delivery' && values.deliveryCharge !== ''
        ? values.deliveryCharge
        : null,
    targetDate: (hasOrders(values) && values.targetDate) || null,
    collectionMethod: values.collectionMethod,
    branchId:
      values.collectionMethod === 'pickup' && hasOrders(values)
        ? values.receivingBranch || null
        : null,
    issuingBranchId: values.issuingBranch || null,
    discount: numberOrZero(values.discount),
    discountUnit: values.discountUnit,
    // Untouched blank rows never reach the server — every payment sent has a
    // positive amount and a named method (the schema enforces it).
    payments: values.payments
      .filter((payment) => payment.amount !== '' && payment.amount > 0)
      .map((payment) => ({
        amount: numberOrZero(payment.amount),
        paymentType: payment.paymentType || null,
      })),
    // Only meaningful for a sale with no orders to find a customer through;
    // it is left blank otherwise. A new buyer is created by the server with
    // the invoice — and only sent while its fields are on screen, so a
    // half-typed buyer can't be created behind a customer block.
    ...buyerPayload(values),
    customers: values.customers.map(customerPayload),
    // Only the choice goes up: the server expands a package's products and
    // prices it from its own catalog.
    packages: values.packages.map((item) => ({
      key: item.key,
      originalPackageId: item.originalPackageId ?? null,
      packageId: item.packageId,
      products: item.products.map(({ productId, branchId }) => ({
        productId,
        branchId,
      })),
      choices: packageChoices(item),
    })),
    materials: values.materials.map((line) => ({
      originalItemId: line.originalItemId ?? null,
      materialId: line.materialId,
      branchId: line.branchId,
      quantity: numberOrZero(line.quantity),
      lineTotal: numberOrZero(line.lineTotal),
    })),
    products: values.products.map(productPayload),
    giftCards: values.giftCards.map(giftCardPayload),
    giftCardRedemptions: values.redemptions.map(redemptionPayload),
  }
}
