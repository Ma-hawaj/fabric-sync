import { SendGiftCardDialog } from '@/features/gift-cards/components/send-gift-card-dialog'
import { NotificationDialog } from '@/features/notifications/notification-dialog'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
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
import { ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { canAccess } from '@/lib/permissions'
import type { Customer } from '@/features/customers/types/customers'
import type { Location } from '@/features/locations/types/location'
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
import type {
  FabricScanTarget,
  FoundMatch,
  ScanResult,
} from './components/invoice-form/scan-bar'
import {
  addScannedMaterial,
  addScannedOrder,
  addScannedProduct,
} from './lib/scan-lines'
import { orderLabels } from './lib/order-materials'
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

/** Scrolls to what a scan changed, unless its top is already in view. */
function revealScanned(target: Element) {
  const bar = document.querySelector('[data-slot=scan-bar]')
  const top = (bar?.getBoundingClientRect().bottom ?? 0) + 12
  const bounds = target.getBoundingClientRect()
  if (bounds.top >= top && bounds.top <= window.innerHeight * 0.6) return
  const scroller = target.closest('[data-slot=workspace-page]')?.parentElement
  // The bar is pinned once the page scrolls, so what lands goes just below it.
  const pinned = (bar?.clientHeight ?? 0) + 12
  const scrollerTop = scroller?.getBoundingClientRect().top ?? 0
  scroller?.scrollBy({
    top: bounds.top - scrollerTop - pinned,
    behavior: 'smooth',
  })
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
  const queryClient = useQueryClient()
  const { user } = useAuth()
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
  // Rows a scan brought in. A scanned line never went through its picker, so
  // its block and label start from these instead.
  const scannedProductsRef = useRef(new Map<string, Product>())
  const scannedMaterialsRef = useRef(new Map<string, Material>())
  // Names of the locations products are sold from, so a line that starts at
  // another line's location can label it.
  const productLocationNamesRef = useRef(
    new Map<string, string>(seeds?.locationLabels),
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
  const rememberProductLocation = (location: Location) => {
    productLocationNamesRef.current.set(location.id, location.name)
  }
  const productLocationLabel = (id: string) =>
    productLocationNamesRef.current.get(id) ??
    (id === stockDefault?.id ? stockDefault.name : null)

  const customerName = (customerIndex: number) => {
    const customer = form.state.values.customers.at(customerIndex)
    return (
      (customer?.mode === 'new'
        ? customer.name
        : pickedCustomersRef.current.get(customer?.existingCustomerId ?? '')
            ?.name) || `Customer ${customerIndex + 1}`
    )
  }

  // A scan can land below the fold; bring it into view, but leave the page
  // still when it is already there. The scan box keeps the focus throughout.
  const [landed, setLanded] = useState<{ fieldId: string } | null>(null)
  useEffect(() => {
    if (!landed) return
    const timer = window.setTimeout(() => {
      const field = document.getElementById(landed.fieldId)
      // An order's card, header included; a line is found by its picker.
      const target = landed.fieldId.endsWith('.editor')
        ? field?.closest('section')
        : field
      if (target) revealScanned(target)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [landed])

  const addScanned = (
    match: FoundMatch,
    fabricTarget: FabricScanTarget,
  ): ScanResult => {
    if (match.kind === 'product') {
      const { product } = match
      const label = productOptionLabel(product)
      const result = addScannedProduct(form.state.values.products, product, {
        defaultLocationId: stockDefault?.id,
        // Saving an edit hands the saved lines' stock back first.
        held: editing ? defaultValues.products : [],
      })
      if (result.outcome === 'unavailable') {
        return {
          ok: false,
          message:
            result.stock > 0
              ? `${label}: all ${result.stock} in stock are already on this invoice.`
              : `${label} is out of stock.`,
        }
      }
      rememberProduct(product)
      scannedProductsRef.current.set(product.id, product)
      for (const stock of product.locations) {
        productLocationNamesRef.current.set(stock.locationId, stock.location)
      }
      form.setFieldValue('products', result.lines)
      setLanded({ fieldId: `products[${result.index}].productId` })
      const line = result.lines[result.index]
      return {
        ok: true,
        item: label,
        detail: line.branchId
          ? `Quantity ${line.quantity}`
          : `Quantity ${line.quantity}. Choose where it is sold from.`,
      }
    }
    const { material } = match
    if (fabricTarget === 'order') {
      const result = addScannedOrder(form.state.values.customers, material, {
        activeOrderKey,
        packages: form.state.values.packages,
        designDefaults,
      })
      if (result.outcome === 'unavailable') {
        return { ok: false, message: `${material.name} is out of stock.` }
      }
      rememberMaterial(material)
      // The order's card reads a fabric it didn't pick itself from this query.
      queryClient.setQueryData(['materials', 'pricing', material.id], material)
      form.setFieldValue('customers', result.customers)
      setActiveOrderKey(result.orderKey)
      const { orders } = result.customers[result.customerIndex]
      const orderIndex = orders.findIndex(
        (order) => order.key === result.orderKey,
      )
      setLanded({
        fieldId: `customers[${result.customerIndex}].orders[${orderIndex}].editor`,
      })
      const label = orderLabels(orders).get(result.orderKey)
      const place = [
        result.customers.length > 1 && customerName(result.customerIndex),
        result.outcome === 'added' ? `${label} (new)` : label,
      ]
        .filter(Boolean)
        .join(', ')
      return {
        ok: true,
        item: material.name,
        detail: result.outsidePackage
          ? `${place}. Not included in ${result.outsidePackage}, so charged separately.`
          : place,
      }
    }
    const result = addScannedMaterial(form.state.values.materials, material)
    if (result.outcome === 'unavailable') {
      return { ok: false, message: `${material.name} is out of stock.` }
    }
    rememberMaterial(material)
    scannedMaterialsRef.current.set(material.id, material)
    form.setFieldValue('materials', result.lines)
    setLanded({ fieldId: `materials[${result.index}].materialId` })
    return {
      ok: true,
      item: material.name,
      detail:
        result.outcome === 'merged'
          ? 'Already on the invoice. Set its quantity there.'
          : 'Enter the quantity and price.',
    }
  }

  // A premade item is often altered on the spot, so a new sale of one leads
  // on to the invoice page, where each product line has a Repair button.
  const offerProductRepair = () => {
    if (!savedInvoice || editing || !canAccess(user, 'POST', '/repairs')) return
    const { products, packages } = form.state.values
    if (
      products.length === 0 &&
      !packages.some(
        (item) => item.products.length > 0 || item.families.length > 0,
      )
    )
      return
    const invoiceId = savedInvoice.id
    toast.info('Does a premade item need altering?', {
      duration: 15_000,
      action: {
        label: 'Book a repair',
        onClick: () =>
          void navigate({
            to: '/invoices/$invoiceId',
            params: { invoiceId },
          }),
      },
    })
  }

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
          // 400s explain what blocks the save (a produced garment removed, a
          // collected order) and 403 says a manager is needed after
          // production has started — both are written to be shown.
          if (
            error instanceof ApiError &&
            (error.status === 400 || error.status === 403)
          ) {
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
  }, [issuingDefault, receivingDefault, form, editing])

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
                offerProductRepair()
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
              <ScanBar
                onMatch={addScanned}
                disabled={mutation.isPending || savedInvoice !== null}
              />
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
                          customerName={customerName}
                          onLocationPicked={rememberProductLocation}
                          locationLabelForId={productLocationLabel}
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
                          initialMaterialForId={(id) =>
                            scannedMaterialsRef.current.get(id) ??
                            seeds?.materials.get(id) ??
                            null
                          }
                          materialLabelForId={(id) =>
                            seeds?.materialLabels.get(id) ??
                            scannedMaterialsRef.current.get(id)?.name ??
                            null
                          }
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
                      {productsField.state.value.map((line, index) => (
                        <ProductBlock
                          key={line.key}
                          form={form as never}
                          lineIndex={index}
                          onProductPicked={rememberProduct}
                          initialProductForId={(id) =>
                            seeds?.products.get(id) ?? null
                          }
                          catalogProductForId={(id) =>
                            scannedProductsRef.current.get(id) ?? null
                          }
                          productLabelForId={(id) => {
                            const scanned = scannedProductsRef.current.get(id)
                            return (
                              seeds?.productLabels.get(id) ??
                              (scanned ? productOptionLabel(scanned) : null)
                            )
                          }}
                          stockDefault={stockDefault}
                          onLocationPicked={rememberProductLocation}
                          locationLabelForId={productLocationLabel}
                          onRemove={() => productsField.removeValue(index)}
                        />
                      ))}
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
                    form.pushFieldValue(
                      'products',
                      // Most sales come off one shelf, so start where the
                      // previous line is sold from.
                      createEmptyProductLine(
                        form.state.values.products.at(-1)?.branchId,
                      ),
                    )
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
