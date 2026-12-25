import type { Package } from './package'

export type NumberInput = number | ''

export interface PackageProductDraft {
  key: string
  /** An exact product, or any variant of a family chosen at the sale. */
  kind: 'product' | 'family'
  productId: string
  familyId: string
  quantity: NumberInput
}

export interface PackageFormValues {
  name: string
  price: NumberInput
  thobeCount: NumberInput
  /** Chosen outright, so an unfilled range never means "any fabric". */
  anyFabric: boolean
  /** Blank leaves that end of the fabric price range open. */
  minFabricPrice: NumberInput
  maxFabricPrice: NumberInput
  products: PackageProductDraft[]
  isActive: boolean
}

export function createEmptyPackageProduct(
  kind: PackageProductDraft['kind'] = 'product',
): PackageProductDraft {
  return {
    key: crypto.randomUUID(),
    kind,
    productId: '',
    familyId: '',
    quantity: 1,
  }
}

export function createEmptyPackageForm(): PackageFormValues {
  return {
    name: '',
    price: '',
    thobeCount: 1,
    anyFabric: false,
    minFabricPrice: '',
    maxFabricPrice: '',
    products: [],
    isActive: true,
  }
}

export function packageToFormValues(item: Package): PackageFormValues {
  return {
    name: item.name,
    price: item.price,
    thobeCount: item.thobeCount,
    anyFabric:
      item.thobeCount > 0 &&
      item.minFabricPrice === null &&
      item.maxFabricPrice === null,
    minFabricPrice: item.minFabricPrice ?? '',
    maxFabricPrice: item.maxFabricPrice ?? '',
    products: item.products.map((line) => ({
      key: crypto.randomUUID(),
      kind: line.familyId ? ('family' as const) : ('product' as const),
      productId: line.productId ?? '',
      familyId: line.familyId ?? '',
      quantity: line.quantity,
    })),
    isActive: item.isActive,
  }
}
