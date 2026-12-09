import { SendGiftCardDialog } from '@/features/gift-cards/components/send-gift-card-dialog'
import { NotificationDialog } from '@/features/notifications/notification-dialog'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { useNavigate } from '@tanstack/react-router'
import {
  BoxesIcon,
  FileDownIcon,
  GiftIcon,
  PlusIcon,
  ShoppingBagIcon,
  UserPlusIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { FieldError } from '@/components/ui/field'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { ApiError } from '@/lib/api'
import type { Customer } from '@/features/customers/types/customers'
import type { Location } from '@/features/locations/types/location'
import { STOCK_FILTERS } from '@/features/locations/lib/location-filters'
import { useInvoiceLocationDefault } from './hooks/use-invoice-location-default'
import { useDesignOptions } from '@/features/design-options/hooks/use-design-options'
import { designDefaultsFromOptions } from './lib/design-slots'
import type { DesignDefaults } from './lib/design-slots'
import type { Product } from '@/features/products/types/product'
import { productOptionLabel } from '@/features/products/types/product'
import { CURRENCY } from '@/lib/currency'
import { CustomerBlock } from './components/invoice-form/customer-block'
import { GiftCardBlock } from './components/invoice-form/gift-card-block'
import {
  InvoiceMobileSummary,
  InvoiceSummary,
} from './components/invoice-form/invoice-summary'
import {
  focusInvoiceField,
  invoiceFieldPath,
  InvoiceWorkspaceContext,
} from './components/invoice-form/invoice-workspace'
import type { InvoiceValidationTarget } from './components/invoice-form/invoice-workspace'
import { MaterialBlock } from './components/invoice-form/material-block'
import { PackageBlock } from './components/invoice-form/package-block'
import { PackagePicker } from './components/invoice-form/package-picker'
import {
  addPackageThobe,
  createPackageDraft,
  removePackageThobes,
} from './lib/invoice-packages'
import type { Material } from './types/materials'
import { ProductBlock } from './components/invoice-form/product-block'
import { ScanBar } from './components/invoice-form/scan-bar'
import { addScannedMaterial, addScannedProduct } from './lib/scan-lines'
import type { ScanMatch } from './lib/scan-lookup'
import { useCreateInvoice } from './hooks/use-create-invoice'
import { usePricing } from './hooks/use-pricing'
import { InvoiceVatRateContext } from './components/invoice-form/vat-rate-context'
import type { CreatedInvoice } from './lib/invoice-payload'
import type { InvoiceEditSeeds } from './lib/invoice-edit-mapper'
import {
  invoiceCreateFormSchema,
  invoiceFormSchema,
} from './lib/invoice-schema'
import { downloadInvoicePdf } from './lib/print-invoice'
import {
  createEmptyCustomer,
  createEmptyGiftCardLine,
  createEmptyInvoiceForm,
  createEmptyProductLine,
  createEmptyMaterialLine,
} from './types/invoice-form'
import type { InvoiceFormValues } from './types/invoice-form'

interface InvoiceFormMutation {
  mutateAsync: (values: InvoiceFormValues) => Promise<CreatedInvoice>
  isPending: boolean
}

interface InvoiceFormProps {
  defaultValues: InvoiceFormValues
  title: string
  subtitle: string
  /** "Saving" on create, "Updating" on edit — labels the toasts. */
  saveVerb: 'Saving' | 'Updating'
  savedVerb: 'saved' | 'updated'
  mutation: InvoiceFormMutation
  /** Rows the edit payload rebuilt, so pickers open labelled. */
  seeds?: InvoiceEditSeeds
  /** Catalog defaults applied to orders added while the form is open. */
  designDefaults?: DesignDefaults
  /** Edits rebuild lines around the ledger: money is shown, not taken. */
  editing?: boolean
  /**
   * The invoice's server-set creation date, for the gift card expiry hint —
   * expiry is checked against when the sale happened, not the editable
   * target. Omitted on create, where the sale is happening today.
   */
  invoiceDate?: string
}

/** Edit and validate invoice lines, fulfilment charges, and tender before saving. */
export function InvoiceForm({
  defaultValues,
  title,
  subtitle,
  saveVerb,
  savedVerb,
  mutation,
  seeds,
  designDefaults = {},
  editing = false,
  invoiceDate,
}: InvoiceFormProps) {
  const navigate = useNavigate()
  const pricing = usePricing()
  const [pricingNeedsRefresh, setPricingNeedsRefresh] = useState(false)
  const candidateRate = editing
    ? defaultValues.expectedVatRate
    : pricing.data?.vatRate
  const vatRate =
    typeof candidateRate === 'number' &&
    Number.isFinite(candidateRate) &&
    candidateRate >= 0 &&
    candidateRate <= 1
      ? candidateRate
      : null
  const [activeOrderKey, setActiveOrderKey] = useState<string | null>(
    defaultValues.customers[0]?.orders[0]?.key ?? null,
  )
  const [validationTarget, setValidationTarget] =
    useState<InvoiceValidationTarget | null>(null)
  // The summary and the sibling blocks need to label a stored id — the name of
  // a picked customer or product. Rows arrive one page at a time, so the whole
  // list is no longer available to look them up: these refs remember each row
  // a picker handed over, keyed by id, and the summary re-reads them on every
  // render (its own subscriptions to the line items already re-render it).
  // On edit they start seeded from the loaded invoice, so the summary reads
  // correctly before anything is re-picked.
  const pickedCustomersRef = useRef(new Map<string, Customer>(seeds?.customers))
  const pickedProductsRef = useRef(new Map<string, Product>(seeds?.products))
  const pickedMaterialsRef = useRef(new Map<string, Material>(seeds?.materials))
  const rememberMaterial = useCallback((material: Material | null) => {
    if (material) pickedMaterialsRef.current.set(material.id, material)
  }, [])
  const rememberCustomer = useCallback((customer: Customer | null) => {
    if (customer) {
      pickedCustomersRef.current.set(customer.id, customer)
    }
  }, [])
  const rememberProduct = useCallback((product: Product | null) => {
    if (product) {
      pickedProductsRef.current.set(product.id, product)
    }
  }, [])
  // A scanned row is remembered like a picked one, so the line's picker and
  // the summary can label it without the row being on a loaded page.
  const productForId = (id: string) =>
    seeds?.products.get(id) ?? pickedProductsRef.current.get(id) ?? null
  const productLabelForId = (id: string) => {
    const seeded = seeds?.productLabels.get(id)
    if (seeded) return seeded
    const product = pickedProductsRef.current.get(id)
    return product ? productOptionLabel(product) : null
  }
  const materialForId = (id: string) =>
    seeds?.materials.get(id) ?? pickedMaterialsRef.current.get(id) ?? null
  const materialLabelForId = (id: string) =>
    seeds?.materialLabels.get(id) ??
    pickedMaterialsRef.current.get(id)?.name ??
    null
  const addScanned = (
    match: Extract<ScanMatch, { kind: 'product' | 'material' }>,
  ) => {
    if (match.kind === 'product') {
      const { product } = match
      rememberProduct(product)
      const result = addScannedProduct(form.state.values.products, product)
      form.setFieldValue('products', result.lines)
      const quantity = result.lines[result.index].quantity
      toast.success(
        result.outcome === 'merged'
          ? `${productOptionLabel(product)} — quantity ${quantity}.`
          : `Added ${productOptionLabel(product)}.`,
      )
      return
    }
    const { material } = match
    rememberMaterial(material)
    const result = addScannedMaterial(form.state.values.materials, material)
    form.setFieldValue('materials', result.lines)
    toast.success(
      result.outcome === 'merged'
        ? `${material.name} is already on the invoice — set its quantity there.`
        : `Added ${material.name}. Enter the quantity sold.`,
    )
  }

  // The picked "Sold From" branch's name feeds each product line's
  // availability text, which needs a named location the way the old whole-list
  // lookup provided it.
  const [soldFromBranchName, setSoldFromBranchName] = useState(
    seeds?.soldFromBranchName ?? '',
  )
  // Gift card expiry is checked against the sale date, not the promised
  // target: on create the sale is today, on edit it is the stored invoice
  // date (matching the backend, which re-checks against that date).
  const redemptionDate = invoiceDate ?? new Date().toISOString().slice(0, 10)

  // Which of the two submit buttons was pressed. A ref rather than state
  // because it is read once inside onSubmit and must not re-render the form.
  const exportAfterSave = useRef(false)
  const [savedInvoice, setSavedInvoice] = useState<CreatedInvoice | null>(null)
  const [giftCardIndex, setGiftCardIndex] = useState(0)
  const giftCards = editing ? [] : (savedInvoice?.giftCards ?? [])
  const giftCardToSend = giftCards.at(giftCardIndex)

  // Use an eligible user default or the sole eligible option. Fill empty fields
  // only, so late data never overwrites saved values or a staff selection.
  const issuingDefault = useInvoiceLocationDefault('issuing')
  const receivingDefault = useInvoiceLocationDefault('receiving')
  const stockDefault = useInvoiceLocationDefault('stock')

  const schema = editing ? invoiceFormSchema : invoiceCreateFormSchema
  const form = useForm({
    defaultValues,
    validators: { onSubmit: schema },
    onSubmitInvalid: ({ value }) => {
      const result = schema.safeParse(value)
      if (result.success) return
      const issue = result.error.issues[0]
      const path = invoiceFieldPath(issue.path)
      if (
        issue.path[0] === 'customers' &&
        issue.path[2] === 'orders' &&
        typeof issue.path[1] === 'number' &&
        typeof issue.path[3] === 'number'
      ) {
        const order = value.customers
          .at(issue.path[1])
          ?.orders.at(issue.path[3])
        if (order) setActiveOrderKey(order.key)
      }
      setValidationTarget((previous) => ({
        path,
        attempt: (previous?.attempt ?? 0) + 1,
      }))
    },
    onSubmit: async ({ value }) => {
      if (savedInvoice || vatRate == null || pricingNeedsRefresh) return
      const pending = mutation.mutateAsync({
        ...value,
        expectedVatRate: vatRate,
      })
      toast.promise(pending, {
        loading: `${saveVerb} invoice...`,
        success: (invoice) =>
          `Invoice ${savedVerb} — total ${CURRENCY} ${invoice.totalPrice.toFixed(2)}.`,
        error: (error) => {
          if (error instanceof ApiError && error.status === 409) {
            if (error.message.startsWith('delivery pricing changed')) {
              setPricingNeedsRefresh(true)
              void pricing.refetch().then((result) => {
                if (!result.isError) setPricingNeedsRefresh(false)
              })
              return 'Delivery pricing changed. Review the refreshed total before saving again.'
            }
            if (error.message.startsWith('VAT rate has changed')) {
              setPricingNeedsRefresh(true)
              if (!editing) {
                void pricing.refetch().then((result) => {
                  if (!result.isError) setPricingNeedsRefresh(false)
                })
              }
              return editing
                ? 'Invoice VAT pricing changed. Reload this invoice before saving again.'
                : 'VAT pricing changed. Review the refreshed totals before saving again.'
            }
            return error.message
          }
          return `Could not ${saveVerb.toLowerCase()} this invoice. Please try again.`
        },
      })

      let saved
      try {
        saved = await pending
      } catch {
        return
      }

      setGiftCardIndex(0)
      setSavedInvoice(saved)

      // The old Print button here printed the form itself — inputs, sidebar
      // and all — because before this there was no invoice document to print.
      // There is now, but only once the invoice has an id, which is why this
      // saves first rather than being a button of its own.
      if (exportAfterSave.current) {
        exportAfterSave.current = false
        try {
          await downloadInvoicePdf(saved.id)
        } catch {
          toast.error(
            `The invoice was ${savedVerb}, but the PDF could not be opened.`,
          )
        }
      }
    },
  })

  useEffect(() => {
    form.setFieldValue('expectedVatRate', vatRate ?? '')
  }, [form, vatRate])

  const deliveryCharge =
    editing && defaultValues.collectionMethod === 'delivery'
      ? defaultValues.deliveryCharge
      : (pricing.data?.deliveryCharge ?? '')
  useEffect(() => {
    form.setFieldValue('deliveryCharge', deliveryCharge)
  }, [form, deliveryCharge])

  useEffect(() => {
    if (!editing && issuingDefault && form.state.values.issuingBranch === '') {
      form.setFieldValue('issuingBranch', issuingDefault.id)
    }
    if (receivingDefault && form.state.values.receivingBranch === '') {
      form.setFieldValue(
        'receivingBranch' as never,
        receivingDefault.id as never,
      )
    }
    if (stockDefault && form.state.values.productBranch === '') {
      form.setFieldValue('productBranch' as never, stockDefault.id as never)
      // The availability text under each product line reads this state, not
      // the picker — keep it in step with the pre-select above.
      setSoldFromBranchName(stockDefault.name)
    }
  }, [issuingDefault, receivingDefault, stockDefault, form, editing])

  useEffect(() => {
    if (!validationTarget) return
    // Customer and payment sections reveal their fields in their own effects.
    const timer = window.setTimeout(
      () => focusInvoiceField(validationTarget.path),
      0,
    )
    return () => window.clearTimeout(timer)
  }, [validationTarget])

  return (
    <InvoiceVatRateContext value={vatRate}>
      <InvoiceWorkspaceContext.Provider
        value={{ activeOrderKey, setActiveOrderKey, validationTarget }}
      >
        <div
          data-slot="workspace-page"
          className="w-full max-w-[100rem] space-y-6 pb-24 xl:pb-0"
        >
          {giftCardToSend ? (
            <SendGiftCardDialog
              key={giftCardToSend.id}
              card={giftCardToSend}
              description={`Invoice saved. Gift card ${giftCardIndex + 1} of ${giftCards.length}. Check the recipient, image, and message before sending.`}
              cancelLabel="Skip"
              onClose={() => setGiftCardIndex((index) => index + 1)}
            />
          ) : (
            <NotificationDialog
              invoiceId={savedInvoice?.id ?? null}
              kind={editing ? 'invoice_updated' : 'invoice_created'}
              onClose={() => {
                setSavedInvoice(null)
                void navigate({ to: '/invoices' })
              }}
            />
          )}

          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-semibold leading-tight tracking-tight">
                {title}
              </h1>
              <p className="text-muted-foreground">{subtitle}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={mutation.isPending || savedInvoice !== null}
              onClick={() => {
                void navigate({ to: '/invoices' })
              }}
            >
              Cancel
            </Button>
          </div>
          {pricingNeedsRefresh && (
            <p role="alert" className="text-sm text-destructive">
              VAT pricing needs refreshing. Reload this invoice if pricing could
              not be refreshed.
            </p>
          )}
          {vatRate == null && (
            <p
              role={pricing.isError ? 'alert' : 'status'}
              className="text-sm text-muted-foreground"
            >
              {pricing.isError
                ? 'Could not load VAT pricing. Reload to try again.'
                : 'Loading VAT pricing...'}
            </p>
          )}
          <ScanBar
            onMatch={addScanned}
            disabled={mutation.isPending || savedInvoice !== null}
          />
          <form
            onSubmit={(event) => {
              event.preventDefault()
              event.stopPropagation()
              if (
                mutation.isPending ||
                savedInvoice !== null ||
                vatRate == null ||
                pricingNeedsRefresh
              )
                return
              const submitter = event.nativeEvent.submitter
              exportAfterSave.current =
                submitter instanceof HTMLButtonElement &&
                submitter.value === 'export'
              void form.handleSubmit()
            }}
            className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]"
          >
            <div className="min-w-0 space-y-5">
              <form.Field name="customers" mode="array">
                {(customersField) => (
                  <div className="space-y-5">
                    {customersField.state.value.map((customer, index) => (
                      <CustomerBlock
                        key={customer.key}
                        form={form as never}
                        customerIndex={index}
                        customerNumber={index + 1}
                        designDefaults={designDefaults}
                        onCustomerPicked={rememberCustomer}
                        initialCustomerForId={(id) =>
                          seeds?.customers.get(id) ?? null
                        }
                        customerLabelForId={(id) =>
                          seeds?.customerLabels.get(id) ?? null
                        }
                        initialMaterialForId={(id) =>
                          seeds?.materials.get(id) ?? null
                        }
                        locationLabelForId={(id) =>
                          seeds?.locationLabels.get(id) ?? null
                        }
                        materialLabelForId={(id) =>
                          seeds?.materialLabels.get(id) ?? null
                        }
                        removable
                        onRemove={() => customersField.removeValue(index)}
                      />
                    ))}
                  </div>
                )}
              </form.Field>

              <form.Field name="packages" mode="array">
                {(packagesField) =>
                  packagesField.state.value.length > 0 && (
                    <section
                      className="space-y-4 rounded-xl border border-border/60 bg-card p-4"
                      aria-label="Packages"
                    >
                      <h2 className="flex items-center gap-2 text-sm font-semibold">
                        <BoxesIcon className="size-4" />
                        Packages
                      </h2>
                      {packagesField.state.value.map((item, index) => (
                        <PackageBlock
                          key={item.key}
                          form={form as never}
                          packageIndex={index}
                          designDefaults={designDefaults}
                          customerName={(customerIndex) => {
                            const customer =
                              form.state.values.customers.at(customerIndex)
                            return (
                              (customer?.mode === 'new'
                                ? customer.name
                                : pickedCustomersRef.current.get(
                                    customer?.existingCustomerId ?? '',
                                  )?.name) || `Customer ${customerIndex + 1}`
                            )
                          }}
                          locationLabelForId={(id) =>
                            seeds?.locationLabels.get(id) ??
                            (id === stockDefault?.id ? stockDefault.name : null)
                          }
                          onRemove={() => {
                            form.setFieldValue(
                              'customers',
                              removePackageThobes(
                                form.state.values.customers,
                                item.key,
                                designDefaults,
                              ),
                            )
                            packagesField.removeValue(index)
                          }}
                        />
                      ))}
                    </section>
                  )
                }
              </form.Field>

              <form.Field name="materials" mode="array">
                {(materialsField) =>
                  materialsField.state.value.length > 0 && (
                    <section
                      className="space-y-4 rounded-xl border border-border/60 bg-card p-4"
                      aria-label="Material sales"
                    >
                      <h2 className="text-sm font-semibold">Materials</h2>
                      <p className="text-xs text-muted-foreground">
                        Sell fabric directly by quantity, without a tailoring
                        order.
                      </p>
                      {materialsField.state.value.map((line, index) => (
                        <MaterialBlock
                          key={line.key}
                          form={form as never}
                          lineIndex={index}
                          onMaterialPicked={rememberMaterial}
                          initialMaterialForId={materialForId}
                          materialLabelForId={materialLabelForId}
                          onRemove={() => materialsField.removeValue(index)}
                        />
                      ))}
                    </section>
                  )
                }
              </form.Field>

              <form.Field name="products" mode="array">
                {(productsField) =>
                  productsField.state.value.length > 0 && (
                    <section
                      className="space-y-4 rounded-xl border border-border/60 bg-card p-4"
                      aria-label="Products"
                    >
                      <h2 className="flex items-center gap-2 text-sm font-semibold">
                        <ShoppingBagIcon className="size-4" />
                        Products
                      </h2>
                      <form.Field name="productBranch">
                        {(field) => (
                          <div className="space-y-2">
                            <Label htmlFor={field.name}>Sold From</Label>
                            <AsyncCombobox<Location>
                              id={field.name}
                              endpoint="/locations"
                              queryKey="invoice-sold-from"
                              searchField="name"
                              filters={STOCK_FILTERS}
                              toOption={(location) => ({
                                value: location.id,
                                label: location.name,
                              })}
                              getValueLabel={(id) =>
                                seeds?.locationLabels.get(id) ??
                                (id === stockDefault?.id
                                  ? stockDefault.name
                                  : null)
                              }
                              value={field.state.value}
                              onValueChange={(value) =>
                                field.handleChange(value ?? '')
                              }
                              onSelectRow={(location) =>
                                setSoldFromBranchName(location?.name ?? '')
                              }
                              placeholder="Search location..."
                              emptyMessage="No locations found."
                            />
                            <FieldError errors={field.state.meta.errors} />
                          </div>
                        )}
                      </form.Field>
                      <form.Subscribe
                        selector={(state) => state.values.productBranch}
                      >
                        {(productBranch) => (
                          <div className="space-y-3">
                            {productsField.state.value.map((line, index) => (
                              <ProductBlock
                                key={line.key}
                                form={form as never}
                                lineIndex={index}
                                onProductPicked={rememberProduct}
                                initialProductForId={productForId}
                                productLabelForId={productLabelForId}
                                branchId={productBranch}
                                branchName={soldFromBranchName}
                                onRemove={() =>
                                  productsField.removeValue(index)
                                }
                              />
                            ))}
                          </div>
                        )}
                      </form.Subscribe>
                    </section>
                  )
                }
              </form.Field>

              <form.Field name="giftCards" mode="array">
                {(giftCardsField) =>
                  giftCardsField.state.value.length > 0 && (
                    <section
                      className="space-y-4 rounded-xl border border-border/60 bg-card p-4"
                      aria-label="Gift cards for sale"
                    >
                      <h2 className="flex items-center gap-2 text-sm font-semibold">
                        <GiftIcon className="size-4" />
                        Gift Cards
                      </h2>
                      {giftCardsField.state.value.map((line, index) => (
                        <GiftCardBlock
                          key={line.key}
                          form={form as never}
                          lineIndex={index}
                          onRemove={() => giftCardsField.removeValue(index)}
                        />
                      ))}
                    </section>
                  )
                }
              </form.Field>

              <div className="flex flex-wrap gap-2 rounded-xl border border-dashed border-border/80 p-3">
                <Button
                  id="customers"
                  variant="outline"
                  type="button"
                  onClick={() => {
                    const customer = createEmptyCustomer(designDefaults)
                    form.pushFieldValue('customers', customer)
                    setActiveOrderKey(customer.orders[0].key)
                  }}
                >
                  <UserPlusIcon className="size-4" />
                  Add Customer
                </Button>
                <PackagePicker
                  onPick={(picked) => {
                    const item = createPackageDraft(
                      picked,
                      stockDefault?.id ?? '',
                    )
                    form.pushFieldValue('packages', item)
                    let customers = form.state.values.customers
                    for (let i = 0; i < item.thobeCount; i += 1) {
                      const added = addPackageThobe(
                        customers,
                        item.key,
                        designDefaults,
                      )
                      customers = added.customers
                      setActiveOrderKey(added.orderKey)
                    }
                    form.setFieldValue('customers', customers)
                  }}
                />
                <Button
                  variant="outline"
                  type="button"
                  onClick={() =>
                    form.pushFieldValue('materials', createEmptyMaterialLine())
                  }
                >
                  <PlusIcon className="size-4" />
                  Add Material
                </Button>
                <Button
                  variant="outline"
                  type="button"
                  onClick={() =>
                    form.pushFieldValue('products', createEmptyProductLine())
                  }
                >
                  <PlusIcon className="size-4" />
                  Add Product
                </Button>
                <Button
                  variant="outline"
                  type="button"
                  onClick={() =>
                    form.pushFieldValue('giftCards', createEmptyGiftCardLine())
                  }
                >
                  <GiftIcon className="size-4" />
                  Sell a Gift Card
                </Button>
              </div>
            </div>
            <aside
              className="min-w-0 xl:sticky xl:top-6 xl:max-h-[calc(100dvh-3rem)] xl:overflow-y-auto xl:overscroll-contain xl:pe-1"
              aria-label="Invoice review"
            >
              <InvoiceSummary
                form={form as never}
                customerNames={pickedCustomersRef}
                productNames={pickedProductsRef}
                materialNames={pickedMaterialsRef}
                locationLabelForId={(id) =>
                  seeds?.locationLabels.get(id) ?? null
                }
                customerLabelForId={(id) =>
                  seeds?.customerLabels.get(id) ?? null
                }
                paymentsLocked={editing}
                redemptionDate={redemptionDate}
              >
                <form.Subscribe
                  selector={(state) =>
                    [state.submissionAttempts, state.isValid] as const
                  }
                >
                  {([submissionAttempts, isValid]) =>
                    submissionAttempts > 0 &&
                    !isValid && (
                      <p
                        role="alert"
                        className="text-sm font-medium text-destructive"
                      >
                        Please fix the highlighted fields before saving.
                      </p>
                    )
                  }
                </form.Subscribe>
                <div className="space-y-2">
                  <Button
                    type="submit"
                    name="invoiceAction"
                    value="save"
                    className="w-full"
                    disabled={
                      mutation.isPending ||
                      savedInvoice !== null ||
                      vatRate == null ||
                      pricingNeedsRefresh
                    }
                  >
                    {mutation.isPending ? 'Saving...' : 'Save invoice'}
                  </Button>
                  <Button
                    type="submit"
                    name="invoiceAction"
                    value="export"
                    variant="outline"
                    className="w-full"
                    disabled={
                      mutation.isPending ||
                      savedInvoice !== null ||
                      vatRate == null ||
                      pricingNeedsRefresh
                    }
                  >
                    <FileDownIcon className="size-4" />
                    Save &amp; Export PDF
                  </Button>
                </div>
              </InvoiceSummary>
            </aside>
            <InvoiceMobileSummary form={form as never} />
          </form>
        </div>
      </InvoiceWorkspaceContext.Provider>
    </InvoiceVatRateContext>
  )
}

export function InvoiceFormPage() {
  const createInvoice = useCreateInvoice()
  const {
    data: designOptions = [],
    isLoading: designsLoading,
    isError: designsError,
    refetch,
  } = useDesignOptions()
  // The form reads defaultValues only on mount, so wait for the catalog rather
  // than filling slots afterwards — that would refill a design staff cleared.
  if (designsError) {
    return (
      <div
        role="alert"
        className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-center text-sm text-destructive"
      >
        <p>
          Design options could not be loaded. Retry before starting an invoice.
        </p>
        <Button type="button" variant="outline" onClick={() => void refetch()}>
          Retry
        </Button>
      </div>
    )
  }
  if (designsLoading) {
    return (
      <div className="py-10 text-center text-sm text-muted-foreground">
        Loading design options...
      </div>
    )
  }
  const designDefaults = designDefaultsFromOptions(designOptions)
  // A plain type annotation (not `satisfies`) so TFormData widens to
  // InvoiceFormValues' union members (e.g. `discount: number | ''`) rather
  // than the narrower literal types inferred from these particular values —
  // the zod schema below expects the wide type.
  const defaultValues: InvoiceFormValues =
    createEmptyInvoiceForm(designDefaults)

  return (
    <InvoiceForm
      defaultValues={defaultValues}
      designDefaults={designDefaults}
      title="New Invoice"
      subtitle="Build an invoice for tailoring, materials, products, or gift cards."
      saveVerb="Saving"
      savedVerb="saved"
      mutation={createInvoice}
    />
  )
}
