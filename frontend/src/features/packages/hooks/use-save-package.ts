import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { Package } from '../types/package'
import type {
  PackageFormValues,
  PackageOptionDraft,
} from '../types/package-form'

// The API reads two open ends as "any fabric".
function bound(value: number | '', open: boolean) {
  return value === '' || open ? null : value
}

function named(
  item: Pick<PackageOptionDraft, 'productId' | 'familyId'>,
  family: boolean,
) {
  return family ? { familyId: item.familyId } : { productId: item.productId }
}

export function packagePayload(values: PackageFormValues) {
  const thobeCount = values.thobeCount === '' ? 0 : values.thobeCount
  const anyFabric = values.anyFabric || thobeCount === 0
  return {
    name: values.name.trim(),
    price: values.price === '' ? 0 : values.price,
    thobeCount,
    fabricPrice: {
      min: bound(values.minFabricPrice, anyFabric),
      max: bound(values.maxFabricPrice, anyFabric),
    },
    products: values.products.map((line) => ({
      ...(line.kind === 'choice'
        ? {
            options: line.options.map((option) =>
              named(option, option.kind === 'family'),
            ),
          }
        : named(line, line.kind === 'family')),
      quantity: line.quantity === '' ? 0 : line.quantity,
    })),
    isActive: values.isActive,
  }
}

export function useCreatePackage() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (values: PackageFormValues) =>
      (await apiClient.post<Package>('/packages', packagePayload(values))).data,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['packages'] })
      // The invoice form's package picker caches under its own key.
      void queryClient.invalidateQueries({ queryKey: ['invoice-package'] })
    },
  })
}

/** PATCH takes any subset, so this also serves activate/deactivate. */
export function useUpdatePackage() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      id,
      ...changes
    }: { id: string } & Partial<ReturnType<typeof packagePayload>>) =>
      (await apiClient.patch<Package>(`/packages/${id}`, changes)).data,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['packages'] })
      // The invoice form's package picker caches under its own key.
      void queryClient.invalidateQueries({ queryKey: ['invoice-package'] })
    },
  })
}
