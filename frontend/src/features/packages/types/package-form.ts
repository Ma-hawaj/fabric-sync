import type { Package } from './package'

export type NumberInput = number | ''

export interface PackageProductDraft {
  key: string
  /** An exact product, any variant of a family, or a choice of `options`. */
  kind: 'product' | 'family' | 'choice'
  productId: string
  familyId: string
  /** Used by a choice only. */
  options: PackageOptionDraft[]
  quantity: NumberInput
}

export interface PackageOptionDraft {
  key: string
  kind: 'product' | 'family'
  productId: string
  familyId: string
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

export function createEmptyPackageOption(
  kind: PackageOptionDraft['kind'] = 'product',
): PackageOptionDraft {
  return { key: crypto.randomUUID(), kind, productId: '', familyId: '' }
}

export function createEmptyPackageProduct(
  kind: PackageProductDraft['kind'] = 'product',
): PackageProductDraft {
  return {
    key: crypto.randomUUID(),
    kind,
    productId: '',
    familyId: '',
    options:
      kind === 'choice'
        ? [createEmptyPackageOption(), createEmptyPackageOption()]
        : [],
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
      kind: line.options?.length
        ? ('choice' as const)
        : line.familyId
          ? ('family' as const)
          : ('product' as const),
      productId: line.productId ?? '',
      familyId: line.familyId ?? '',
      options: (line.options ?? []).map((option) => ({
        key: crypto.randomUUID(),
        kind: option.familyId ? ('family' as const) : ('product' as const),
        productId: option.productId ?? '',
        familyId: option.familyId ?? '',
      })),
      quantity: line.quantity,
    })),
    isActive: item.isActive,
  }
}
