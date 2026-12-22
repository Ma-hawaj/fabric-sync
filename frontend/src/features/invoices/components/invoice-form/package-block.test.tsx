import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useForm } from '@tanstack/react-form'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { listResponse } from '@/lib/list-fixtures'
import { createEmptyInvoiceForm } from '../../types/invoice-form'
import type { InvoicePackageDraft } from '../../types/invoice-form'
import { PackageBlock } from './package-block'

const LOCATIONS = [
  { id: 'main', name: 'Main', isActive: true, holdsStock: true },
  { id: 'riffa', name: 'Riffa', isActive: true, holdsStock: true },
]
const stock = (id: string, name: string, main: number, riffa: number) => ({
  id,
  name,
  sku: null,
  unitPrice: 5,
  isActive: true,
  locations: [
    { locationId: 'main', location: 'Main', quantity: main },
    { locationId: 'riffa', location: 'Riffa', quantity: riffa },
  ],
})
const PRODUCTS = [stock('cap', 'Cap', 0, 4), stock('s', 'Shemagh S', 2, 7)]

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }))
vi.mock('@/lib/api', () => ({
  apiClient: { get: apiGet },
  ApiError: class ApiError extends Error {},
}))

function draft(branchId: string): InvoicePackageDraft {
  return {
    key: 'a',
    packageId: 'pack',
    name: 'Eid',
    price: 30,
    thobeCount: 0,
    products: [{ productId: 'cap', name: 'Cap', quantity: 1, branchId }],
    families: [
      {
        familyId: 'shemagh',
        name: 'Shemagh',
        quantity: 2,
        variants: [{ productId: 's', name: 'Shemagh S', unitPrice: 5 }],
        picks: [
          { productId: 's', branchId },
          { productId: 's', branchId },
        ],
      },
    ],
    minFabricPrice: null,
    maxFabricPrice: null,
    keptMaterialIds: [],
  }
}

function Harness({ item }: { item: InvoicePackageDraft }) {
  const form = useForm({
    defaultValues: {
      ...createEmptyInvoiceForm(),
      customers: [],
      packages: [item],
    },
  })
  return (
    <>
      <PackageBlock
        form={form as never}
        packageIndex={0}
        customerName={() => 'Ali'}
        onLocationPicked={vi.fn()}
        locationLabelForId={(id) =>
          LOCATIONS.find((location) => location.id === id)?.name ?? null
        }
        onRemove={vi.fn()}
      />
      <form.Subscribe selector={(state) => state.values.packages[0]}>
        {(value) => (
          <output data-testid="package">{JSON.stringify(value)}</output>
        )}
      </form.Subscribe>
    </>
  )
}

function renderPackage(item: InvoicePackageDraft) {
  apiGet.mockImplementation((url: string) =>
    Promise.resolve({
      data: listResponse<unknown>(
        url.startsWith('/products') ? PRODUCTS : LOCATIONS,
      ),
    }),
  )
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Harness item={item} />
    </QueryClientProvider>,
  )
}

/** The locations in order: the cap, then each shemagh. */
function locations() {
  const item = JSON.parse(
    screen.getByTestId('package').textContent,
  ) as InvoicePackageDraft
  return [
    item.products[0].branchId,
    ...item.families[0].picks.map((pick) => pick.branchId),
  ]
}

async function choose(label: string, name: RegExp) {
  const input = screen.getByLabelText(label)
  fireEvent.pointerDown(input)
  fireEvent.mouseDown(input)
  fireEvent.click(input)
  fireEvent.click(await screen.findByRole('option', { name }))
}

describe('PackageBlock locations', () => {
  it('sells each piece from its own location', async () => {
    renderPackage(draft('main'))
    // The cap has none at the default location; each shemagh has two there.
    expect(await screen.findByText('Available: 0')).toBeTruthy()
    expect(screen.getAllByText('Available: 2')).toHaveLength(2)

    await choose('Sold From for Cap', /Riffa.*4 available/)
    await waitFor(() => expect(locations()).toEqual(['riffa', 'main', 'main']))
    await choose('Sold From for Shemagh 2', /Riffa.*7 available/)
    await waitFor(() => expect(locations()).toEqual(['riffa', 'main', 'riffa']))
  })

  it('answers every blank location with the first one chosen', async () => {
    renderPackage(draft(''))
    await choose('Sold From for Shemagh 1', /Riffa/)
    await waitFor(() =>
      expect(locations()).toEqual(['riffa', 'riffa', 'riffa']),
    )
  })
})

it('picks a product for each piece of a choice', async () => {
  const item = draft('main')
  item.families = [
    {
      choiceId: 'choice',
      name: 'Cap or Shemagh (any size)',
      quantity: 2,
      variants: [
        { productId: 'cap', name: 'Cap', unitPrice: 5 },
        { productId: 's', name: 'Shemagh S', unitPrice: 5 },
      ],
      picks: [
        { productId: '', branchId: 'main' },
        { productId: '', branchId: 'main' },
      ],
    },
  ]
  renderPackage(item)

  expect(screen.getByText(/pick one for each piece/)).toBeTruthy()
  fireEvent.click(
    screen.getByRole('combobox', { name: 'Cap or Shemagh (any size) 2' }),
  )
  const shemagh = await screen.findByRole('option', { name: 'Shemagh S' })
  fireEvent.pointerDown(shemagh, { pointerType: 'mouse' })
  fireEvent.click(shemagh)
  const value = JSON.parse(
    screen.getByTestId('package').textContent,
  ) as InvoicePackageDraft
  expect(value.families[0].picks.map((pick) => pick.productId)).toEqual([
    '',
    's',
  ])
})
