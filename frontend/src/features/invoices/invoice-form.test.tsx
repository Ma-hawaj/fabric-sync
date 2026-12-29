import { describe, expect, it, vi } from 'vitest'
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { InvoiceForm, InvoiceFormPage } from './invoice-form'

import {
  createEmptyInvoiceForm,
  createEmptyOrder,
  createEmptyPayment,
} from './types/invoice-form'
import type { InvoiceFormValues } from './types/invoice-form'
import { apiGetMock, listResponse } from '@/lib/list-fixtures'
import { recentOrdersSearch } from './hooks/use-recent-order-designs'

// Hoisted by vitest above these imports at transform time.
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}))

vi.mock('@/features/notifications/notification-dialog', () => ({
  NotificationDialog: ({ invoiceId }: { invoiceId: string | null }) =>
    invoiceId ? <p>Invoice saved</p> : null,
}))
const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }))
vi.mock('@/lib/api', () => ({
  apiBaseUrl: '/api',
  apiClient: { get: apiGet },
  ApiError: class ApiError extends Error {},
}))

function clientForForm() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(['design-options', ''], {
    data: [],
    page: 1,
    perPage: 100,
    total: 0,
    pageCount: 1,
  })
  client.setQueryData(['pricing'], {
    vatRate: 0.1,
    deliveryCharge: 3,
    urgentCharge: { amount: 5, unit: 'amount' },
    customerMaterialBasePrice: 20,
  })
  client.setQueryData(['default-location'], {
    defaultLocation: null,
    defaultLocationId: null,
  })
  apiGet.mockImplementation(
    apiGetMock({
      '/customers': [],
      '/locations': [],
      '/materials': [],
      '/products': [],
    }),
  )
  return client
}

function designOption(category: string, slug: string, isActive = true) {
  return {
    id: `${category}-${slug}`,
    category,
    slug,
    label: slug,
    cost: 0,
    sortOrder: 1,
    isActive,
    isDefault: false,
    hasImage: false,
    imageUrl: '',
  }
}

/** Opens an order's list of the customer's past designs (a popover). */
async function openPastDesigns(
  order: ReturnType<typeof within>,
  title: 'Last design' | 'Recent designs',
) {
  fireEvent.click(order.getByRole('button', { name: new RegExp(`^${title}`) }))
  return within(await screen.findByRole('dialog', { name: title }))
}

/** Opens an order card's editor, if it is collapsed. */
function expandOrder(region: HTMLElement) {
  const toggle = region.querySelector('[aria-controls$=".editor"]')
  if (toggle?.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
  return within(region)
}

function seedDesignOptions(
  client: QueryClient,
  options: ReturnType<typeof designOption>[],
) {
  client.setQueryData(['design-options', ''], listResponse(options))
}

function clientWithCollars() {
  const client = clientForForm()
  seedDesignOptions(client, [
    designOption('neck', 'round'),
    designOption('neck', 'square'),
  ])
  return client
}

function renderPage(client = clientForForm()) {
  return render(
    <QueryClientProvider client={client}>
      <InvoiceFormPage />
    </QueryClientProvider>,
  )
}

function validInvoice(
  overrides: Partial<InvoiceFormValues> = {},
): InvoiceFormValues {
  const values = createEmptyInvoiceForm()
  values.issuingBranch = 'issuer'
  values.receivingBranch = 'pickup'
  values.payments = [
    { ...createEmptyPayment(), amount: 10, paymentType: 'cash' },
  ]
  values.customers[0].existingCustomerId = 'customer-1'
  values.customers[0].measurement.type = 'body'
  values.customers[0].measurement.fit = 'medium'
  values.customers[0].orders[0] = {
    ...createEmptyOrder(),
    materialSource: 'customer',
    customerMaterialDescription: 'White linen',
    materialAmount: 3.5,
    productionLocationId: 'workshop',
    price: 20,
  }
  return { ...values, ...overrides }
}

function renderInvoice(values = validInvoice(), client = clientForForm()) {
  const save = vi
    .fn()
    .mockResolvedValue({ id: 'saved-invoice', totalPrice: 40 })
  render(
    <QueryClientProvider client={client}>
      <InvoiceForm
        defaultValues={values}
        title="New Invoice"
        subtitle="Build the order, then review and save."
        saveVerb="Saving"
        savedVerb="saved"
        mutation={{ mutateAsync: save, isPending: false }}
      />
    </QueryClientProvider>,
  )
  return save
}

describe('InvoiceFormPage validation (zod + TanStack Form)', () => {
  it('treats a custom fit as ready and preserves it when saving', async () => {
    const values = validInvoice()
    values.customers[0].measurement.fit = 'Slim with extra chest room'
    const save = renderInvoice(values)
    expect(
      screen.getByText('Type: body · Fit: Slim with extra chest room'),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() => expect(save).toHaveBeenCalledOnce())
    expect(
      (save.mock.calls[0][0] as InvoiceFormValues).customers[0].measurement.fit,
    ).toBe('Slim with extra chest room')
  })

  it('requires the blank opening payment to be filled before saving', async () => {
    const values = validInvoice()
    values.payments = [createEmptyPayment()]
    const save = renderInvoice(values)
    const payment = within(screen.getByRole('region', { name: 'Payment' }))

    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    expect(
      await payment.findByText('Enter an amount greater than 0.'),
    ).toBeTruthy()
    expect(payment.getByText('Pick how this payment was made.')).toBeTruthy()
    expect(
      payment
        .getByRole('combobox', { name: 'Method' })
        .getAttribute('aria-invalid'),
    ).toBe('true')
    expect(save).not.toHaveBeenCalled()
  })

  it('saves without a payment once a full discount is added after a failed save', async () => {
    const values = validInvoice()
    values.payments = [createEmptyPayment()]
    const save = renderInvoice(values)
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await screen.findByText('Enter an amount greater than 0.')

    fireEvent.click(screen.getByRole('button', { name: 'Add discount' }))
    // More than the sale, in the default flat unit, is capped at the sale.
    fireEvent.change(screen.getByLabelText('Discount'), {
      target: { value: '100000' },
    })
    expect(await screen.findByText(/no payment needed/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() => expect(save).toHaveBeenCalledOnce())
  })

  it('automatically selects the sole eligible location for each invoice role', async () => {
    const client = clientForForm()
    apiGet.mockImplementation(
      apiGetMock({
        '/locations': [
          {
            id: 'only-location',
            name: 'Only branch',
            isActive: true,
            receivesOrders: true,
            holdsStock: true,
            producesOrders: true,
          },
        ],
      }),
    )
    const values = validInvoice({
      issuingBranch: '',
      receivingBranch: '',
    })
    values.customers[0].orders[0].productionLocationId = ''
    const save = renderInvoice(values, client)
    await waitFor(() =>
      expect(
        screen.getByLabelText<HTMLInputElement>('Issuing branch').value,
      ).toBe('Only branch'),
    )
    await waitFor(() =>
      expect(
        screen.getByLabelText<HTMLInputElement>('Collection branch').value,
      ).toBe('Only branch'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          issuingBranch: 'only-location',
          receivingBranch: 'only-location',
          customers: [
            expect.objectContaining({
              orders: [
                expect.objectContaining({
                  productionLocationId: 'only-location',
                }),
              ],
            }),
          ],
        }),
      ),
    )
  })
  it('prefills issuing and collection branches from the default location', async () => {
    const client = clientForForm()
    client.setQueryData(['default-location'], {
      defaultLocation: {
        id: 'default-branch',
        name: 'Default branch',
        isActive: true,
        receivesOrders: true,
        holdsStock: true,
        producesOrders: true,
      },
      defaultLocationId: 'default-branch',
    })
    const save = renderInvoice(
      validInvoice({ issuingBranch: '', receivingBranch: '' }),
      client,
    )
    await waitFor(() =>
      expect(
        screen.getByLabelText<HTMLInputElement>('Collection branch').value,
      ).toBe('Default branch'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          issuingBranch: 'default-branch',
          receivingBranch: 'default-branch',
        }),
      ),
    )
  })
  it('shows fulfilment-specific fields while preserving the issuing branch', async () => {
    const save = renderInvoice({
      ...validInvoice(),
      issuingBranch: 'issuer',
      receivingBranch: 'pickup',
    })
    expect(screen.getByLabelText('Collection branch')).toBeTruthy()
    expect(screen.queryByLabelText('Delivery address')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Delivery' }))
    expect(screen.queryByLabelText('Collection branch')).toBeNull()
    expect(screen.queryByLabelText('Delivery address')).toBeNull()
    expect(
      screen.getByText('Delivery uses the customer’s address.'),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          issuingBranch: 'issuer',
          collectionMethod: 'delivery',
        }),
      ),
    )
  })
  it('highlights a missing payment method and clears the error after choosing one', async () => {
    const values = validInvoice()
    values.payments = [createEmptyPayment()]
    const save = renderInvoice(values)
    // Keep queries out of the large, unrelated order editor.
    const payment = within(screen.getByRole('region', { name: 'Payment' }))
    const saveButton = screen.getByRole('button', { name: 'Save invoice' })
    fireEvent.change(payment.getByLabelText('Amount'), {
      target: { value: '10' },
    })
    fireEvent.click(saveButton)

    expect(
      await payment.findByText('Pick how this payment was made.'),
    ).toBeTruthy()
    const method = payment.getByRole('combobox', { name: 'Method' })
    expect(method.getAttribute('aria-invalid')).toBe('true')
    expect(save).not.toHaveBeenCalled()

    fireEvent.click(method)
    const cash = within(screen.getByRole('listbox')).getByRole('option', {
      name: 'Cash',
    })
    fireEvent.pointerDown(cash, {
      pointerType: 'mouse',
    })
    fireEvent.click(cash)
    fireEvent.click(saveButton)

    await waitFor(() => {
      expect(payment.queryByText('Pick how this payment was made.')).toBeNull()
      expect(method.getAttribute('aria-invalid')).toBe('false')
      expect(save).toHaveBeenCalledOnce()
    })
    expect(
      (save.mock.calls[0][0] as InvoiceFormValues).payments[0],
    ).toMatchObject({ amount: 10, paymentType: 'cash' })
  })

  it('requires a target date for an urgent order and clears the error when that order becomes regular', async () => {
    const values = validInvoice()
    values.customers[0].orders.push({
      ...values.customers[0].orders[0],
      key: crypto.randomUUID(),
    })
    const save = renderInvoice(values)
    const firstOrderUrgency = screen.getByLabelText('Urgent order 1', {
      selector: '[role="switch"]',
    })
    const secondOrderUrgency = screen.getByLabelText('Urgent order 2', {
      selector: '[role="switch"]',
    })
    const saveButton = screen.getByRole('button', { name: 'Save invoice' })

    fireEvent.click(firstOrderUrgency)
    expect(firstOrderUrgency.getAttribute('aria-checked')).toBe('true')
    expect(secondOrderUrgency.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(saveButton)

    expect(
      await screen.findByText('Pick a target date for urgent orders.'),
    ).toBeTruthy()
    expect(
      screen
        .getByLabelText('Target Date (required)')
        .getAttribute('aria-invalid'),
    ).toBe('true')
    expect(save).not.toHaveBeenCalled()

    fireEvent.click(firstOrderUrgency)
    await waitFor(() => {
      expect(
        screen.queryByText('Pick a target date for urgent orders.'),
      ).toBeNull()
    })
    expect(screen.getByLabelText('Target Date (optional)')).toBeTruthy()
    expect(secondOrderUrgency.getAttribute('aria-checked')).toBe('false')
  })

  it('shows the zod error inline on the field and a banner, blocking submit', async () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))

    expect(
      await screen.findByText(
        'Pick an existing customer or switch to "+ New Customer".',
      ),
    ).toBeTruthy()
    expect(
      screen.getByText('Please fix the highlighted fields before saving.'),
    ).toBeTruthy()
  })

  it('preselects catalog defaults for a new invoice', () => {
    const client = clientForForm()
    client.setQueryData(['design-options', ''], {
      data: [
        {
          id: 'thob-1',
          category: 'thob_type',
          slug: 'saudi',
          label: 'Saudi thobe',
          cost: 0,
          sortOrder: 1,
          isActive: true,
          isDefault: true,
          hasImage: false,
          imageUrl: '',
        },
        {
          id: 'neck-1',
          category: 'neck',
          slug: 'china',
          label: 'CHINA collar',
          cost: 0,
          sortOrder: 1,
          isActive: true,
          isDefault: true,
          hasImage: false,
          imageUrl: '',
        },
      ],
      page: 1,
      perPage: 100,
      total: 2,
      pageCount: 1,
    })

    renderPage(client)

    expect(
      screen.getByRole('button', { name: 'Choose Thob Type' }).textContent,
    ).toContain('Saudi thobe')
    expect(
      screen.getByRole('button', { name: 'Choose Collar' }).textContent,
    ).toContain('CHINA collar')
  })

  it('clears the error on the next submit attempt once the field is fixed', async () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await screen.findByText(
      'Pick an existing customer or switch to "+ New Customer".',
    )

    // Switch to a new adult customer with a name and phone — now valid,
    // aside from still needing a material/quantity on the order.
    fireEvent.click(screen.getByText('+ New Customer'))
    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Ahmed Al-Mansoori' },
    })
    fireEvent.change(screen.getByLabelText('Phone'), {
      target: { value: '+971-50-1234567' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))

    expect(
      screen.queryByText(
        'Pick an existing customer or switch to "+ New Customer".',
      ),
    ).toBeNull()
    expect(
      await screen.findByText('Pick a material and quantity.'),
    ).toBeTruthy()
  })
})

describe('Invoice workspace', () => {
  it('keeps optional sections out of the initial workspace until added', () => {
    renderInvoice()
    expect(screen.queryByRole('region', { name: 'Products' })).toBeNull()
    expect(
      screen.queryByRole('region', { name: 'Gift cards for sale' }),
    ).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add Product' }))
    expect(screen.getByRole('region', { name: 'Products' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sell a Gift Card' }))
    expect(
      screen.getByRole('region', { name: 'Gift cards for sale' }),
    ).toBeTruthy()
  })

  it('adds another material that saves as its own order with the same designs', async () => {
    const values = validInvoice()
    values.customers[0].orders[0].collar = 'round'
    const client = clientWithCollars()
    // The shop's one workshop, which a new order is made at by default.
    apiGet.mockImplementation(
      apiGetMock({
        '/customers': [],
        '/locations': [
          {
            id: 'workshop',
            name: 'Workshop',
            isActive: true,
            receivesOrders: false,
            holdsStock: true,
            producesOrders: true,
          },
        ],
        '/materials': [],
        '/products': [],
      }),
    )
    const save = renderInvoice(values, client)
    fireEvent.click(
      screen.getByRole('button', { name: 'Add another material to order 1' }),
    )
    const material = within(
      screen.getByRole('region', { name: 'Order 1, material 2' }),
    )
    // Its designs come from order 1, so it offers no pickers of its own…
    expect(material.getByText(/Same designs as order 1/)).toBeTruthy()
    expect(material.queryByRole('button', { name: 'Choose Collar' })).toBeNull()
    // …but it needs a fabric of its own before the invoice can be saved.
    fireEvent.click(material.getByRole('radio', { name: 'Customer' }))
    fireEvent.change(material.getByLabelText('Customer fabric description'), {
      target: { value: 'Grey wool' },
    })
    // Made at the workshop by default, like any new order.
    await waitFor(() =>
      expect(material.getByDisplayValue('Workshop')).toBeTruthy(),
    )
    expect(
      screen.getByText(/— Order 1 · Material 2/, { selector: 'span' }),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() => expect(save).toHaveBeenCalledOnce())
    const orders = (save.mock.calls[0][0] as InvoiceFormValues).customers[0]
      .orders
    expect(orders).toHaveLength(2)
    expect(orders[0]).toMatchObject({
      collar: 'round',
      customerMaterialDescription: 'White linen',
    })
    expect(orders[1]).toMatchObject({
      collar: 'round',
      customerMaterialDescription: 'Grey wool',
      materialAmount: 3.5,
      productionLocationId: 'workshop',
    })
  })

  it("keeps another material's designs in step with its order", async () => {
    const values = validInvoice()
    const lead = values.customers[0].orders[0]
    lead.collar = 'round'
    values.customers[0].orders.push({
      ...lead,
      key: 'material-2',
      linkedToKey: lead.key,
      collar: 'square',
      customerMaterialDescription: 'Grey wool',
    })
    const save = renderInvoice(values, clientWithCollars())
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() => expect(save).toHaveBeenCalledOnce())
    expect(
      (save.mock.calls[0][0] as InvoiceFormValues).customers[0].orders[1]
        .collar,
    ).toBe('round')
  })

  it("lets an order take another order's designs, and give them back", async () => {
    const values = validInvoice()
    const first = values.customers[0].orders[0]
    first.collar = 'round'
    values.customers[0].orders.push({
      ...first,
      key: 'second',
      collar: 'square',
      customerMaterialDescription: 'Grey wool',
    })
    const save = renderInvoice(values, clientWithCollars())
    const second = expandOrder(screen.getByRole('region', { name: 'Order 2' }))
    fireEvent.click(second.getByRole('button', { name: 'Same design as…' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /Order 1/ }))
    const material = expandOrder(
      await screen.findByRole('region', { name: 'Order 1, material 2' }),
    )
    expect(material.getByText(/Same designs as order 1/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() => expect(save).toHaveBeenCalledOnce())
    expect(
      (save.mock.calls[0][0] as InvoiceFormValues).customers[0].orders[1],
    ).toMatchObject({ collar: 'round', linkedToKey: first.key })

    fireEvent.click(
      material.getByRole('button', { name: 'Use its own designs' }),
    )
    const own = within(await screen.findByRole('region', { name: 'Order 2' }))
    // It keeps the designs it had, now as its own to change.
    expect(
      own.getByRole('button', { name: 'Choose Collar' }).textContent,
    ).toContain('round')
    expect(own.queryByText(/Same designs as order 1/)).toBeNull()
  })

  it('saves an order that used its own designs again unlinked, with the designs it had', async () => {
    const values = validInvoice()
    const first = values.customers[0].orders[0]
    first.collar = 'round'
    values.customers[0].orders.push({
      ...first,
      key: 'second',
      collar: 'square',
      customerMaterialDescription: 'Grey wool',
    })
    const save = renderInvoice(values, clientWithCollars())
    const second = expandOrder(screen.getByRole('region', { name: 'Order 2' }))
    fireEvent.click(second.getByRole('button', { name: 'Same design as…' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /Order 1/ }))
    const material = expandOrder(
      await screen.findByRole('region', { name: 'Order 1, material 2' }),
    )
    fireEvent.click(
      material.getByRole('button', { name: 'Use its own designs' }),
    )
    await screen.findByRole('region', { name: 'Order 2' })
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() => expect(save).toHaveBeenCalledOnce())
    const unlinked = (save.mock.calls[0][0] as InvoiceFormValues).customers[0]
      .orders[1]
    expect(unlinked.collar).toBe('round')
    expect(unlinked.linkedToKey).toBeUndefined()
  })

  it('keeps an order’s card, and what was picked on it, when it joins another order’s design', async () => {
    const values = validInvoice()
    values.customers[0].orders.push({
      ...values.customers[0].orders[0],
      key: 'second',
      customerMaterialDescription: 'Grey wool',
    })
    renderInvoice(values, clientWithCollars())
    const card = screen.getByRole('region', { name: 'Order 2' })
    const second = expandOrder(card)
    fireEvent.click(second.getByRole('button', { name: 'Add a note' }))
    const note = second.getByLabelText('More Details')
    expect(document.activeElement).toBe(note)
    fireEvent.click(second.getByRole('button', { name: 'Same design as…' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /Order 1/ }))
    // The same element, renamed: it moved rather than being rebuilt.
    await waitFor(() =>
      expect(card.getAttribute('aria-label')).toBe('Order 1, material 2'),
    )
    expect(card.isConnected).toBe(true)
    expect(within(card).getByLabelText('More Details')).toBe(note)
  })

  it('keeps the other materials together when their order is removed', () => {
    const values = validInvoice()
    const lead = values.customers[0].orders[0]
    values.customers[0].orders.push(
      { ...lead, key: 'm2', linkedToKey: lead.key },
      { ...lead, key: 'm3', linkedToKey: lead.key },
    )
    renderInvoice(values)
    fireEvent.click(screen.getByRole('button', { name: 'Remove order 1' }))
    expect(screen.getByRole('region', { name: 'Order 1' })).toBeTruthy()
    expect(
      screen.getByRole('region', { name: 'Order 1, material 2' }),
    ).toBeTruthy()
    expect(
      screen.queryByRole('region', { name: 'Order 1, material 3' }),
    ).toBeNull()
  })

  it("fills an order's designs from the customer's last order", async () => {
    const client = clientForForm()
    seedDesignOptions(client, [
      designOption('thob_type', 'saudi'),
      designOption('neck', 'round'),
      designOption('sleeve', 'cuff', false),
    ])
    client.setQueryData(
      ['orders', recentOrdersSearch('customer-1')],
      listResponse([
        {
          orderNumber: 41,
          invoiceDate: '2026-03-02',
          thobeType: 'saudi',
          collar: 'round',
          sleeve: 'cuff',
          fPocket: null,
          sPocket: null,
          patti: null,
          emd: null,
        },
      ]),
    )
    const save = renderInvoice(validInvoice(), client)
    const order = within(screen.getByRole('region', { name: 'Order 1' }))
    // Hidden until wanted.
    expect(screen.queryByText(/Thob Type saudi/)).toBeNull()
    let past = await openPastDesigns(order, 'Last design')
    const caption = past.getByText(/Thob Type saudi/).textContent
    expect(caption).toContain('Thob Type saudi · Collar round · Sleeve cuff')
    expect(caption).toContain(
      'Sleeve cuff isn’t in the design catalog and won’t be copied',
    )
    fireEvent.click(
      past.getByRole('button', { name: 'Use the designs of ORD-41' }),
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Last design' })).toBeNull(),
    )
    past = await openPastDesigns(order, 'Last design')
    expect(
      past
        .getByRole('button', { name: 'Designs of ORD-41 chosen' })
        .hasAttribute('disabled'),
    ).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() => expect(save).toHaveBeenCalledOnce())
    expect(
      (save.mock.calls[0][0] as InvoiceFormValues).customers[0].orders[0],
    ).toMatchObject({
      thobeType: 'saudi',
      collar: 'round',
      // Retired since: the draft keeps its own choice.
      sleeve: '',
      fPocket: '',
      emd: '',
    })
  })

  it("offers the customer's last three different designs to choose from", async () => {
    const client = clientForForm()
    seedDesignOptions(client, [
      designOption('thob_type', 'saudi'),
      designOption('neck', 'round'),
      designOption('neck', 'square'),
      designOption('neck', 'band'),
    ])
    const past = (orderNumber: number, collar: string) => ({
      orderNumber,
      invoiceDate: '2026-03-02',
      thobeType: 'saudi',
      collar,
      sleeve: null,
      fPocket: null,
      sPocket: null,
      patti: null,
      emd: null,
    })
    client.setQueryData(
      ['orders', recentOrdersSearch('customer-1')],
      listResponse([
        past(44, 'round'),
        past(43, 'round'),
        past(42, 'square'),
        past(41, 'band'),
        past(40, 'round'),
      ]),
    )
    const save = renderInvoice(validInvoice(), client)
    const order = within(screen.getByRole('region', { name: 'Order 1' }))
    let recent = await openPastDesigns(order, 'Recent designs')
    expect(
      recent
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual([
      'Use the designs of ORD-44',
      'Use the designs of ORD-42',
      'Use the designs of ORD-41',
    ])
    fireEvent.click(
      recent.getByRole('button', { name: 'Use the designs of ORD-42' }),
    )
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Recent designs' }),
      ).toBeNull(),
    )
    recent = await openPastDesigns(order, 'Recent designs')
    expect(
      recent.getByRole('button', { name: 'Designs of ORD-42 chosen' }),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() => expect(save).toHaveBeenCalledOnce())
    expect(
      (save.mock.calls[0][0] as InvoiceFormValues).customers[0].orders[0],
    ).toMatchObject({ thobeType: 'saudi', collar: 'square' })
  })

  it('copies nothing while the design catalog could not be loaded', async () => {
    const client = clientForForm()
    client.removeQueries({ queryKey: ['design-options'] })
    const lookup = apiGet.getMockImplementation()
    apiGet.mockImplementation((url: string, ...rest: unknown[]) =>
      url.startsWith('/design-options')
        ? Promise.reject(new Error('catalog down'))
        : lookup?.(url, ...rest),
    )
    client.setQueryData(
      ['orders', recentOrdersSearch('customer-1')],
      listResponse([
        {
          orderNumber: 41,
          invoiceDate: '2026-03-02',
          thobeType: 'saudi',
          collar: 'round',
          sleeve: null,
          fPocket: null,
          sPocket: null,
          patti: null,
          emd: null,
        },
      ]),
    )
    renderInvoice(validInvoice(), client)
    const order = within(screen.getByRole('region', { name: 'Order 1' }))
    await waitFor(() =>
      expect(client.getQueryState(['design-options', ''])?.status).toBe(
        'error',
      ),
    )
    const past = await openPastDesigns(order, 'Last design')
    const caption = past.getByText(/Thob Type saudi/).textContent
    expect(caption).not.toContain('design catalog')
    expect(past.queryByRole('button', { name: /designs of ORD/i })).toBeNull()
  })

  it('offers no copy when none of the last order’s designs are in the catalog', async () => {
    const client = clientForForm()
    seedDesignOptions(client, [designOption('thob_type', 'saudi')])
    // An imported order keeps the free text it was written with.
    client.setQueryData(
      ['orders', recentOrdersSearch('customer-1')],
      listResponse([
        {
          orderNumber: 7,
          invoiceDate: '2024-11-20',
          thobeType: 'Kuwaiti',
          collar: 'Round neck',
          sleeve: null,
          fPocket: null,
          sPocket: null,
          patti: null,
          emd: null,
        },
      ]),
    )
    renderInvoice(validInvoice(), client)
    const order = within(screen.getByRole('region', { name: 'Order 1' }))
    const past = await openPastDesigns(order, 'Last design')
    expect(past.getByText(/Thob Type Kuwaiti/).textContent).toContain(
      'None of these are in the design catalog.',
    )
    expect(past.queryByRole('button', { name: /designs of ORD/i })).toBeNull()
  })

  it('duplicates a saved order as a new line, opens only its editor, and preserves both lines on save', async () => {
    const values = validInvoice()
    const originalOrder = values.customers[0].orders[0]
    originalOrder.originalOrderId = 'saved-order'
    originalOrder.originalPricing = {
      inputs: { ...originalOrder },
      basePrice: 20,
      price: 20,
      urgentCharge: 0,
    }
    const originalKey = values.customers[0].orders[0].key
    const save = renderInvoice(values)
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate order 1' }))
    expect(
      within(screen.getByRole('region', { name: 'Order 1' })).queryByRole(
        'button',
        { name: 'Choose Collar' },
      ),
    ).toBeNull()
    expect(
      within(screen.getByRole('region', { name: 'Order 2' })).getByRole(
        'button',
        { name: 'Choose Collar' },
      ),
    ).toBeTruthy()
    await waitFor(() =>
      expect(
        screen.getByText('Subtotal (incl. VAT)').parentElement?.textContent,
      ).toContain('40.00'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() => expect(save).toHaveBeenCalledOnce())
    const saved = save.mock.calls[0][0] as InvoiceFormValues
    expect(saved.customers[0].orders).toHaveLength(2)
    expect(saved.customers[0].orders[0].key).toBe(originalKey)
    expect(saved.customers[0].orders[0].originalOrderId).toBe('saved-order')
    expect(saved.customers[0].orders[1].key).not.toBe(originalKey)
    expect(saved.customers[0].orders[1].originalOrderId).toBeUndefined()
    expect(saved.customers[0].orders[1].originalPricing).toBeUndefined()
    expect(saved.customers[0].orders[1]).toMatchObject({
      customerMaterialDescription: 'White linen',
      materialAmount: 3.5,
      price: 20,
    })
  })

  it('opens a collapsed invalid order and focuses its first issue when saving', async () => {
    const values = validInvoice()
    values.customers[0].orders[0].customerMaterialDescription = ''
    const save = renderInvoice(values)
    fireEvent.click(screen.getByRole('button', { name: 'Add Another Order' }))
    expect(
      within(screen.getByRole('region', { name: 'Order 1' })).queryByRole(
        'button',
        { name: 'Choose Collar' },
      ),
    ).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: 'Order 1' })).getByRole(
          'button',
          { name: 'Choose Collar' },
        ),
      ).toBeTruthy(),
    )
    await waitFor(() =>
      expect(document.activeElement?.id).toBe(
        'customers[0].orders[0].customerMaterialDescription',
      ),
    )
    expect(save).not.toHaveBeenCalled()
  })

  it('opens missing measurement details even when staff have hidden them', async () => {
    const values = validInvoice()
    values.customers[0].measurement.type = ''
    const save = renderInvoice(values)
    fireEvent.click(screen.getByRole('button', { name: 'Hide measurements' }))
    expect(screen.queryByRole('radio', { name: 'Body' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
    expect(await screen.findByRole('radio', { name: 'Body' })).toBeTruthy()
    await waitFor(() =>
      expect(document.activeElement?.closest('[role="radiogroup"]')?.id).toBe(
        'customers[0].measurement.type',
      ),
    )
    expect(save).not.toHaveBeenCalled()
  })
})

it('adds direct material lines after removing the tailoring customer block', async () => {
  renderPage()
  fireEvent.click(screen.getByRole('button', { name: 'Remove customer 1' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add Material' }))
  expect(screen.getByLabelText('Material')).toBeTruthy()
  expect(screen.getByLabelText('Sold From')).toBeTruthy()
  expect(screen.queryByText('Pick where this order is made.')).toBeNull()
  fireEvent.change(screen.getByLabelText('Quantity'), {
    target: { value: '2.5' },
  })
  fireEvent.change(screen.getByLabelText(/Total price/), {
    target: { value: '27.5' },
  })
  expect(await screen.findByText(/net .*25\.00 \+ VAT/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
  expect(await screen.findByText('Pick a material.')).toBeTruthy()
  expect(
    screen.queryByText(
      'Pick an existing customer or switch to "+ New Customer".',
    ),
  ).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Remove material 1' }))
  expect(screen.queryByLabelText('Material')).toBeNull()
})

it('saves material and gift-card sales together and includes materials in both invoice totals', async () => {
  const values = validInvoice()
  values.customers = []
  values.materials = [
    {
      key: 'material-sale',
      materialId: 'material-1',
      branchId: 'store-1',
      quantity: 2.5,
      lineTotal: 27.5,
    },
  ]
  values.giftCards = [
    {
      key: 'card-sale',
      code: '',
      amount: 50,
      boughtFor: 'Gift recipient',
      recipientPhone: '+97333112233',
      expiresOn: '',
    },
  ]
  values.discount = 10
  values.discountUnit = 'percent'
  values.payments = [
    { key: 'opening-payment', amount: 10, paymentType: 'cash' },
  ]
  const save = renderInvoice(values)
  save.mockResolvedValue({
    id: 'saved-invoice',
    totalPrice: 74.75,
    giftCards: [],
  })
  expect(
    screen.getByText('Subtotal (incl. VAT)').parentElement?.textContent,
  ).toContain('27.50')
  expect(screen.getByText('VAT (10%)').parentElement?.textContent).toContain(
    '6.80',
  )
  expect(
    screen.getByText('Total without VAT').parentElement?.textContent,
  ).toContain('67.95')
  expect(
    screen.getByText('Total incl. VAT').parentElement?.textContent,
  ).toContain('74.75')
  expect(screen.getByText('Balance due').parentElement?.textContent).toContain(
    '64.75',
  )
  expect(screen.getByLabelText('Invoice total').textContent).toContain('74.75')
  expect(screen.queryByLabelText('Code')).toBeNull()
  expect(
    screen.getByText(/A unique code is generated automatically/),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Save invoice' }))
  await waitFor(() => expect(save).toHaveBeenCalledOnce())
  const saved = save.mock.calls[0][0] as InvoiceFormValues
  expect(saved.customers).toEqual([])
  expect(saved.materials).toEqual(values.materials)
  expect(saved.giftCards).toEqual(values.giftCards)
  expect(saved.payments).toEqual(values.payments)
})
