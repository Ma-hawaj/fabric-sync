import type { Package } from '@/features/packages/types/package'
import { createEmptyCustomer, createEmptyOrder } from '../types/invoice-form'
import type {
  InvoiceCustomerDraft,
  InvoiceOrderDraft,
  InvoicePackageDraft,
} from '../types/invoice-form'
import type { DesignDefaults } from './design-slots'

/** The package's terms are copied onto the draft, so the form needs no lookup. */
export function createPackageDraft(
  item: Package,
  branchId: string,
): InvoicePackageDraft {
  return {
    key: crypto.randomUUID(),
    packageId: item.id,
    name: item.name,
    price: item.price,
    thobeCount: item.thobeCount,
    branchId,
    products: item.products.map(({ productId, name, quantity }) => ({
      productId,
      name,
      quantity,
    })),
    minFabricPrice: item.minFabricPrice,
    maxFabricPrice: item.maxFabricPrice,
    keptMaterialIds: [],
  }
}

// What staff can enter on an order. Price, urgent charge and the stock and
// production locations are left out: the form fills those in by itself.
const ENTERED_FIELDS = [
  'thobeType',
  'fPocket',
  'sPocket',
  'collar',
  'sleeve',
  'patti',
  'emd',
  'moreDetails',
  'materialSource',
  'customerMaterialDescription',
  'customerMaterialBasePrice',
  'materialId',
  'materialAmount',
  'isUrgent',
] as const satisfies ReadonlyArray<keyof InvoiceOrderDraft>

/**
 * An order nobody has filled in yet, which a packaged thobe can replace: every
 * field staff can enter still holds what a blank order starts with.
 */
export function isUntouched(
  order: InvoiceOrderDraft,
  defaults: DesignDefaults = {},
): boolean {
  const blank = createEmptyOrder(defaults)
  return (
    !order.originalOrderId &&
    !order.packageKey &&
    ENTERED_FIELDS.every((field) => order[field] === blank[field])
  )
}

function withOrder(
  customer: InvoiceCustomerDraft,
  order: InvoiceOrderDraft,
  defaults: DesignDefaults,
): InvoiceCustomerDraft {
  return {
    ...customer,
    orders: [
      ...customer.orders.filter((o) => !isUntouched(o, defaults)),
      order,
    ],
  }
}

/** Adds one thobe of a package to a customer, the last one unless told. */
export function addPackageThobe(
  customers: InvoiceCustomerDraft[],
  packageKey: string,
  defaults: DesignDefaults = {},
  customerIndex = customers.length - 1,
): { customers: InvoiceCustomerDraft[]; orderKey: string } {
  const order = { ...createEmptyOrder(defaults), packageKey }
  const blocks = customers.length
    ? customers
    : [{ ...createEmptyCustomer(defaults), orders: [] }]
  const target = Math.max(customerIndex, 0)
  return {
    customers: blocks.map((customer, index) =>
      index === target ? withOrder(customer, order, defaults) : customer,
    ),
    orderKey: order.key,
  }
}

// A customer block has to hold an order, so one emptied by a move or removal
// gets a blank one back.
function refill(
  customer: InvoiceCustomerDraft,
  defaults: DesignDefaults,
): InvoiceCustomerDraft {
  return customer.orders.length
    ? customer
    : { ...customer, orders: [createEmptyOrder(defaults)] }
}

export function movePackageThobe(
  customers: InvoiceCustomerDraft[],
  orderKey: string,
  customerIndex: number,
  defaults: DesignDefaults = {},
): InvoiceCustomerDraft[] {
  const order = customers
    .flatMap((customer) => customer.orders)
    .find((item) => item.key === orderKey)
  if (!order) return customers
  return customers
    .map((customer) => ({
      ...customer,
      orders: customer.orders.filter((item) => item.key !== orderKey),
    }))
    .map((customer, index) =>
      index === customerIndex ? withOrder(customer, order, defaults) : customer,
    )
    .map((customer) => refill(customer, defaults))
}

export function removePackageThobes(
  customers: InvoiceCustomerDraft[],
  packageKey: string,
  defaults: DesignDefaults = {},
): InvoiceCustomerDraft[] {
  return customers.map((customer) =>
    refill(
      {
        ...customer,
        orders: customer.orders.filter(
          (order) => order.packageKey !== packageKey,
        ),
      },
      defaults,
    ),
  )
}
