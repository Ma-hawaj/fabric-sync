import type { Package } from './package'

export type NumberInput = number | ''

export interface PackageProductDraft {
  key: string
  productId: string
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

export function createEmptyPackageProduct(): PackageProductDraft {
  return { key: crypto.randomUUID(), productId: '', quantity: 1 }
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
      productId: line.productId,
      quantity: line.quantity,
    })),
    isActive: item.isActive,
  }
}
