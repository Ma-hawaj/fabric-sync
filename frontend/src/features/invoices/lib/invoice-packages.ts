import type { Package } from '@/features/packages/types/package'
import { createEmptyCustomer, createEmptyOrder } from '../types/invoice-form'
import type {
  InvoiceCustomerDraft,
  InvoiceOrderDraft,
  InvoicePackageDraft,
  InvoicePackagePick,
} from '../types/invoice-form'
import type { InvoiceEditPackage } from '../types/invoice-edit'
import type { DesignDefaults } from './design-slots'
import { detachOrders } from './order-materials'

/**
 * The package's terms are copied onto the draft, so the form needs no lookup.
 * Every product starts at `branchId`.
 */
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
    products: item.products.flatMap(({ productId, name, quantity }) =>
      productId ? [{ productId, name, quantity, branchId }] : [],
    ),
    families: item.products.flatMap((line) =>
      line.familyId
        ? [
            {
              familyId: line.familyId,
              name: line.name,
              quantity: line.quantity,
              variants: line.variants ?? [],
              picks: emptyPicks(line.quantity, branchId),
            },
          ]
        : [],
    ),
    minFabricPrice: item.minFabricPrice,
    maxFabricPrice: item.maxFabricPrice,
    keptMaterialIds: [],
  }
}

/** One pick per piece; a fractional quantity is picked as one. */
function emptyPicks(quantity: number, branchId: string): InvoicePackagePick[] {
  return Array.from(
    { length: Number.isInteger(quantity) ? quantity : 1 },
    () => ({ productId: '', branchId }),
  )
}

/**
 * The picks as the API's choices: each piece is one of the item's quantity,
 * so pieces of the same size from the same location add up (a fractional item
 * is one pick).
 */
export function packageChoices(item: InvoicePackageDraft) {
  return item.families.flatMap((family) => {
    const each = family.quantity / Math.max(family.picks.length, 1)
    const totals = new Map<string, InvoicePackagePick & { quantity: number }>()
    for (const { productId, branchId } of family.picks) {
      if (!productId) continue
      const key = `${productId} ${branchId}`
      const quantity = (totals.get(key)?.quantity ?? 0) + each
      totals.set(key, { productId, branchId, quantity })
    }
    return [...totals.values()].map((choice) => ({
      familyId: family.familyId,
      ...choice,
    }))
  })
}

/**
 * The sold package back as a draft: exact lines stay products, lines chosen
 * for an "any size of" item become that item's picks again.
 */
export function packageDraftFromEdit(
  item: InvoiceEditPackage,
): Pick<InvoicePackageDraft, 'products' | 'families'> {
  const products = item.products
    .filter((line) => !line.familyId)
    .map(({ productId, name, quantity, branchId }) => ({
      productId,
      name,
      quantity,
      branchId: branchId ?? '',
    }))
  const families = (item.families ?? []).map((family) => {
    const lines = item.products.filter(
      (line) => line.familyId === family.familyId,
    )
    const quantity = lines.reduce((sum, line) => sum + line.quantity, 0)
    const whole = lines.every((line) => Number.isInteger(line.quantity))
    const pick = (line: (typeof lines)[number]): InvoicePackagePick => ({
      productId: line.productId,
      branchId: line.branchId ?? '',
    })
    const picks = whole
      ? lines.flatMap((line) =>
          Array.from({ length: line.quantity }, () => pick(line)),
        )
      : lines.slice(0, 1).map(pick)
    return {
      familyId: family.familyId,
      name: family.name,
      quantity,
      variants: family.variants,
      picks,
    }
  })
  return { products, families }
}

/**
 * Fills the package's still-blank locations with one just chosen, so a package
 * sold from a single place is answered once.
 */
export function fillPackageLocations(
  item: InvoicePackageDraft,
  branchId: string,
): InvoicePackageDraft {
  const fill = <T extends { branchId: string }>(line: T): T =>
    line.branchId ? line : { ...line, branchId }
  return {
    ...item,
    products: item.products.map(fill),
    families: item.families.map((family) => ({
      ...family,
      picks: family.picks.map(fill),
    })),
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
  return !order.packageKey && isBlank(order, defaults)
}

function isBlank(order: InvoiceOrderDraft, defaults: DesignDefaults): boolean {
  const blank = createEmptyOrder(defaults)
  return (
    !order.originalOrderId &&
    ENTERED_FIELDS.every((field) => order[field] === blank[field])
  )
}

function withOrder(
  customer: InvoiceCustomerDraft,
  order: InvoiceOrderDraft,
  defaults: DesignDefaults,
): InvoiceCustomerDraft {
  // A blank order other orders follow for their designs leads a design
  // group, so it stays even though nobody has filled it in.
  const leads = new Set(customer.orders.map((o) => o.linkedToKey))
  return {
    ...customer,
    orders: [
      ...customer.orders.filter(
        (o) => leads.has(o.key) || !isUntouched(o, defaults),
      ),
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
  // The thobe leaves its design group: the designs are a customer's choice.
  const moved = { ...order, linkedToKey: undefined }
  return customers
    .map((customer) => ({
      ...customer,
      orders: detachOrders(customer.orders, new Set([orderKey])).filter(
        (item) => item.key !== orderKey,
      ),
    }))
    .map((customer, index) =>
      index === customerIndex ? withOrder(customer, moved, defaults) : customer,
    )
    .map((customer) => refill(customer, defaults))
}

/**
 * Puts a standalone order in a package thobe's place. The order stays with its
 * own customer; the thobe it replaces becomes a standalone order, or goes away
 * if nobody had filled it in.
 */
export function replacePackageThobe(
  customers: InvoiceCustomerDraft[],
  thobeKey: string,
  orderKey: string,
  defaults: DesignDefaults = {},
): InvoiceCustomerDraft[] {
  const orders = customers.flatMap((customer) => customer.orders)
  const thobe = orders.find((order) => order.key === thobeKey)
  const incoming = orders.find((order) => order.key === orderKey)
  if (!thobe?.packageKey || !incoming || incoming.packageKey) return customers
  const { packageKey } = thobe
  return customers.map((customer) =>
    refill(
      {
        ...customer,
        orders: (isBlank(thobe, defaults)
          ? detachOrders(customer.orders, new Set([thobeKey]))
          : customer.orders
        ).flatMap((order) => {
          if (order.key === orderKey) return [{ ...order, packageKey }]
          if (order.key !== thobeKey) return [order]
          return isBlank(order, defaults)
            ? []
            : [{ ...order, packageKey: undefined }]
        }),
      },
      defaults,
    ),
  )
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
        orders: detachOrders(
          customer.orders,
          new Set(
            customer.orders
              .filter((order) => order.packageKey === packageKey)
              .map((order) => order.key),
          ),
        ).filter((order) => order.packageKey !== packageKey),
      },
      defaults,
    ),
  )
}
