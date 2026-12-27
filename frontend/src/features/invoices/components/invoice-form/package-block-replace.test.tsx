import { expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useForm } from '@tanstack/react-form'
import { allRowsKey, listResponse } from '@/lib/list-fixtures'
import { createEmptyCustomer, createEmptyOrder } from '../../types/invoice-form'
import type { InvoiceCustomerDraft } from '../../types/invoice-form'
import { PackageBlock } from './package-block'

it('replaces a package thobe with an eligible standalone order', async () => {
  const client = new QueryClient()
  client.setQueryData(
    allRowsKey('materials'),
    listResponse([
      { id: 'cotton', name: 'Cotton', normalPrice: 30 },
      { id: 'silk', name: 'Silk', normalPrice: 90 },
    ]),
  )
  const orders = [
    { ...createEmptyOrder(), key: 'cotton', materialId: 'cotton' },
    { ...createEmptyOrder(), key: 'silk', materialId: 'silk' },
    {
      ...createEmptyOrder(),
      key: 'own',
      materialSource: 'customer' as const,
      customerMaterialDescription: 'Linen',
    },
    { ...createEmptyOrder(), key: 'thobe', packageKey: 'pack' },
  ]
  let read = (): InvoiceCustomerDraft[] => []
  function Harness() {
    const form = useForm({
      defaultValues: {
        customers: [{ ...createEmptyCustomer(), orders }],
        packages: [
          {
            key: 'pack',
            packageId: 'eid',
            name: 'Eid',
            price: 35,
            thobeCount: 1,
            products: [],
            families: [],
            minFabricPrice: 20,
            maxFabricPrice: 40,
            keptMaterialIds: [],
          },
        ],
      },
    })
    read = () => form.state.values.customers
    return (
      <PackageBlock
        form={form as never}
        packageIndex={0}
        customerName={() => 'Ali'}
        onLocationPicked={() => {}}
        locationLabelForId={() => null}
        onRemove={() => {}}
      />
    )
  }
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  )

  fireEvent.click(
    screen.getByRole('combobox', { name: 'Replace thobe 1 with an order' }),
  )
  const silk = await screen.findByRole('option', { name: /Silk.*price range/ })
  expect(silk.getAttribute('aria-disabled')).toBe('true')
  const own = screen.getByRole('option', { name: /not shop fabric/ })
  expect(own.getAttribute('aria-disabled')).toBe('true')
  const cotton = screen.getByRole('option', { name: 'Order 1 · Cotton' })
  fireEvent.pointerDown(cotton, { pointerType: 'mouse' })
  fireEvent.click(cotton)

  expect(
    read()[0].orders.map(({ key, packageKey }) => [key, packageKey]),
  ).toEqual([
    ['cotton', 'pack'],
    ['silk', undefined],
    ['own', undefined],
  ])
})
