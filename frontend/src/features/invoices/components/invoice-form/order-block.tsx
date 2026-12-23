import * as React from 'react'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import { useStore } from '@tanstack/react-form'
import { useQuery } from '@tanstack/react-query'
import { Switch } from '@base-ui/react/switch'
import { apiClient } from '@/lib/api'
import {
  calculateGarmentPrice,
  preservesOriginalOrderPricing,
  pricingTier,
  calculateUrgentCharge,
} from '../../lib/garment-pricing'
import { usePricing } from '../../hooks/use-pricing'
import { SegmentedOptions } from '@/components/form/segmented-options'
import {
  PRODUCTION_FILTERS,
  productionLocations,
} from '@/features/locations/lib/location-filters'
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  NotebookPenIcon,
  UnlinkIcon,
  XIcon,
} from 'lucide-react'
import { NumberField, TextField } from '@/components/form/fields'
import { AsyncCombobox } from '@/components/form/async-combobox'
import { Button } from '@/components/ui/button'
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '@/components/ui/combobox'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { CURRENCY } from '@/lib/currency'
import { useDesignOptions } from '@/features/design-options/hooks/use-design-options'
import type { Location } from '@/features/locations/types/location'
import { useApplicableDefaultLocation } from '@/features/locations/hooks/use-default-location'
import { useLocation } from '@/features/locations/hooks/use-location'
import { useInvoiceLocationDefault } from '../../hooks/use-invoice-location-default'
import { GrossVatHint } from './gross-vat-hint'
import { DesignPicker } from './design-picker'
import { PackageFabricField } from './package-fabric-field'
import { fabricRangeLabel } from '@/features/packages/types/package'
import {
  focusInvoiceField,
  invoiceFieldPath,
  useInvoiceWorkspace,
} from './invoice-workspace'
import { orderDraftSchema } from '../../lib/invoice-schema'
import {
  DESIGN_SLOTS,
  DESIGN_SLOT_LABELS,
  describeDesigns,
  designValuesFrom,
  hasAnyDesign,
} from '../../lib/design-slots'
import type { DesignValues } from '../../lib/design-slots'
import {
  designLinkTargets,
  designsToFollow,
  linksToFollow,
} from '../../lib/order-materials'
import { useRecentOrderDesigns } from '../../hooks/use-recent-order-designs'
import { RecentDesigns } from './recent-designs'
import { SameDesignMenu } from './same-design-menu'
import { cn } from '@/lib/utils'
import {
  materialTotalStock,
  materialStockAvailable,
} from '../../types/materials'
import type { Material } from '../../types/materials'
import type {
  InvoiceFormApi,
  InvoiceOrderDraft,
} from '../../types/invoice-form'

function materialOptionLabel(material: Material) {
  return material.sku ? `${material.name} (${material.sku})` : material.name
}

interface StockLocationOption {
  id: string
  name: string
  quantity: number
  unit: string
}

function stockOptionLabel(option: StockLocationOption) {
  return `${option.name} (${option.quantity} ${option.unit})`
}

interface OrderBlockProps {
  form: InvoiceFormApi
  customerIndex: number
  orderIndex: number
  orderNumber: number
  /** The row behind a stored id on an edit form, before anything is re-picked. */
  initialMaterialForId?: (id: string) => Material | null
  /** The label for a stored id whose row isn't loaded yet (edit forms). */
  materialLabelForId?: (id: string) => string | null
  locationLabelForId?: (id: string) => string | null
  onRemove: () => void
  removable: boolean
  /**
   * Set on another material of order `orderNumber` (2 for its second): the
   * card takes that order's designs rather than offering its own.
   */
  materialNumber?: number
  onDuplicate?: () => void
}

export function OrderBlock({
  form,
  customerIndex,
  orderIndex,
  orderNumber,
  initialMaterialForId,
  materialLabelForId,
  locationLabelForId,
  onRemove,
  removable,
  materialNumber = 0,
  onDuplicate,
}: OrderBlockProps) {
  const base = `customers[${customerIndex}].orders[${orderIndex}]`
  const workspace = useInvoiceWorkspace()
  const [localExpanded, setLocalExpanded] = useState(true)
  const [showErrors, setShowErrors] = useState(false)
  const [showNotes, setShowNotes] = useState(false)
  const materialSource = useStore(
    form.store,
    (state) =>
      state.values.customers[customerIndex]?.orders[orderIndex]
        ?.materialSource ?? 'shop',
  )
  // The row behind the stored `materialId`, remembered from the picker. The
  // "Material from" options come from the material's own stock rows, which the list
  // endpoint returns nested — so the whole materials list is not needed. On an
  // edit form it starts seeded from the loaded invoice, with live stock at the
  // stored location, so the current "Made At" resolves without re-picking.
  const storedMaterialId = (
    form.state.values as unknown as {
      customers?: { orders?: { materialId?: string }[] }[]
    }
  ).customers?.[customerIndex]?.orders?.[orderIndex]?.materialId
  const [pickedMaterial, setPickedMaterial] = useState<Material | null>(() =>
    storedMaterialId
      ? (initialMaterialForId?.(storedMaterialId) ?? null)
      : null,
  )
  // Stock keeps its own default; production prefers the selected stock source
  // when that location can produce orders.
  const stockDefault = useApplicableDefaultLocation('stock')
  const productionDefault = useInvoiceLocationDefault('production')
  // The whole design catalog, shared across every order block on the form —
  // one cached request for all seven pickers, however many orders there are.
  const {
    data: designOptions = [],
    isLoading: designLoading,
    isError: designError,
  } = useDesignOptions()
  const draft = useStore(
    form.store,
    (state): InvoiceOrderDraft | undefined =>
      state.values.customers[customerIndex]?.orders[orderIndex],
  )
  const [productionChosen, setProductionChosen] = useState(
    !!draft?.productionLocationId,
  )
  const soldIn = useStore(form.store, (state) =>
    draft?.packageKey
      ? state.values.packages.find((item) => item.key === draft.packageKey)
      : undefined,
  )
  const materialLocationId =
    materialSource === 'shop' && draft?.materialId
      ? draft.materialLocationId || null
      : null
  const materialLocation = useLocation(
    productionChosen ? null : materialLocationId,
  )
  const preferredProduction =
    (materialLocation.data &&
      productionLocations([materialLocation.data])[0]) ||
    productionDefault
  const unchanged = !!draft && preservesOriginalOrderPricing(draft)
  // Saved money only carries over while the thobe stays on the same side of a
  // package, as on the server. A packaged thobe's saved price is its share of
  // the package, not a catalog price, so only its urgent charge is kept.
  const packageUnchanged =
    unchanged && !!draft.originalPricing?.packaged === !!draft.packageKey
  const preservePricing = packageUnchanged && !draft.packageKey
  const selectedId = draft?.materialId ?? ''
  const pickedMatches = pickedMaterial?.id === selectedId
  const hasPickedPrices =
    pickedMatches &&
    pickedMaterial.juniorPrice != null &&
    pickedMaterial.normalPrice != null &&
    pickedMaterial.largePrice != null
  // Edit-form seeds contain stock and labels but not current catalog prices.
  const { data: currentMaterial, isError: materialError } = useQuery({
    queryKey: ['materials', 'pricing', selectedId],
    queryFn: async () =>
      (await apiClient.get<Material>(`/materials/${selectedId}`)).data,
    enabled:
      !preservePricing &&
      materialSource === 'shop' &&
      !!selectedId &&
      !hasPickedPrices,
    staleTime: 5 * 60 * 1000,
    retry: false,
  })
  const pricingMaterial = hasPickedPrices
    ? pickedMaterial
    : (currentMaterial ?? null)
  const resolvedMaterial = pickedMatches
    ? pickedMaterial
    : (currentMaterial ?? null)
  React.useEffect(() => {
    const locations =
      resolvedMaterial?.locations.filter(materialStockAvailable) ?? []
    const preferredStock =
      locations.find((stock) => stock.locationId === stockDefault?.id) ??
      (locations.length === 1 ? locations[0] : null)
    const stockField = `${base}.materialLocationId` as never
    if (
      materialSource === 'shop' &&
      preferredStock &&
      !form.state.values.customers[customerIndex]?.orders[orderIndex]
        ?.materialLocationId
    ) {
      form.setFieldValue(stockField, preferredStock.locationId as never)
    }
  }, [
    stockDefault,
    resolvedMaterial,
    form,
    base,
    materialSource,
    customerIndex,
    orderIndex,
  ])
  React.useEffect(() => {
    // An early user/sole-branch default can be replaced once the material
    // source resolves. Saved and manually selected branches always win.
    if (
      productionChosen ||
      (materialLocationId && materialLocation.isPending)
    ) {
      return
    }
    const next = preferredProduction?.id ?? ''
    if (
      form.state.values.customers[customerIndex]?.orders[orderIndex]
        ?.productionLocationId !== next
    ) {
      form.setFieldValue(`${base}.productionLocationId` as never, next as never)
    }
  }, [
    productionChosen,
    materialLocationId,
    materialLocation.isPending,
    preferredProduction,
    form,
    base,
    customerIndex,
    orderIndex,
  ])
  const { data: pricingRules } = usePricing()
  const savedPricing = preservePricing ? draft.originalPricing : undefined
  const pricing = savedPricing
    ? {
        tier:
          draft?.materialSource === 'shop'
            ? pricingTier(Number(draft.materialAmount))
            : null,
        base: savedPricing.basePrice,
        designCost:
          Math.round((savedPricing.price - savedPricing.basePrice) * 100) / 100,
        total: savedPricing.price,
      }
    : draft &&
        !designLoading &&
        !designError &&
        !(materialError && !hasPickedPrices)
      ? calculateGarmentPrice(
          draft,
          pricingMaterial,
          designOptions,
          pricingRules?.customerMaterialBasePrice ?? null,
        )
      : null
  const computedPrice = pricing?.total ?? ''
  const keptPricing =
    savedPricing ?? (packageUnchanged ? draft.originalPricing : undefined)
  const computedUrgentCharge = keptPricing
    ? keptPricing.urgentCharge
    : draft?.isUrgent
      ? calculateUrgentCharge(computedPrice, pricingRules?.urgentCharge)
      : 0
  React.useEffect(() => {
    if (draft && draft.urgentCharge !== computedUrgentCharge) {
      form.setFieldValue(
        `${base}.urgentCharge` as never,
        computedUrgentCharge as never,
      )
      if (form.state.submissionAttempts > 0) void form.validate('submit')
    }
  }, [form, base, draft, computedUrgentCharge])
  React.useEffect(() => {
    if (draft && draft.price !== computedPrice) {
      form.setFieldValue(`${base}.price` as never, computedPrice as never)
    }
  }, [form, base, draft, computedPrice])

  const expanded = workspace
    ? workspace.activeOrderKey === draft?.key
    : localExpanded
  const setExpanded = (next: boolean) => {
    if (workspace)
      workspace.setActiveOrderKey(next ? (draft?.key ?? null) : null)
    else setLocalExpanded(next)
  }
  const validation = orderDraftSchema.safeParse(draft)
  const name = materialNumber
    ? `Order ${orderNumber}, material ${materialNumber}`
    : `Order ${orderNumber}`
  // Another material of an order follows that order's designs: whatever the
  // lead's pickers (or "Same as last time") set, this order takes too.
  const lead = useStore(form.store, (state) =>
    draft?.linkedToKey
      ? state.values.customers
          .at(customerIndex)
          ?.orders.find((order) => order.key === draft.linkedToKey)
      : undefined,
  )
  React.useEffect(() => {
    if (!draft || !lead) return
    for (const [field, value] of Object.entries(designsToFollow(draft, lead)))
      form.setFieldValue(`${base}.${field}` as never, value as never)
  }, [form, base, draft, lead])
  // Any of the customer's other orders, packaged or not, can lend this one
  // its designs; it then follows them like another material of that order.
  const customerOrders = useStore(
    form.store,
    (state) => state.values.customers.at(customerIndex)?.orders,
  )
  const linkTargets = React.useMemo(
    () =>
      customerOrders && draft
        ? designLinkTargets(customerOrders, draft.key)
        : [],
    [customerOrders, draft],
  )
  const followDesigns = (targetKey: string) => {
    if (!customerOrders || !draft) return
    for (const [index, leadKey] of linksToFollow(
      customerOrders,
      draft.key,
      targetKey,
    ))
      form.setFieldValue(
        `customers[${customerIndex}].orders[${index}].linkedToKey` as never,
        leadKey as never,
      )
  }
  const keepOwnDesigns = () =>
    form.setFieldValue(`${base}.linkedToKey` as never, undefined as never)
  // A returning customer's recent designs, any of which this order can reuse.
  const customerId = useStore(form.store, (state) => {
    const customer = state.values.customers.at(customerIndex)
    return customer?.mode === 'existing' ? customer.existingCustomerId : ''
  })
  const { data: recentDesigns = [] } = useRecentOrderDesigns(customerId)
  const applyDesigns = (designs: Partial<DesignValues>) => {
    for (const [field, value] of Object.entries(designs)) {
      form.setFieldValue(`${base}.${field}` as never, value as never)
    }
    if (form.state.submissionAttempts > 0) void form.validate('submit')
  }
  const thobe = designOptions.find(
    (option) =>
      option.category === 'thob_type' && option.slug === draft?.thobeType,
  )
  const fabric =
    materialSource === 'unknown'
      ? 'Unknown material'
      : materialSource === 'customer'
        ? draft?.customerMaterialDescription || 'Customer fabric'
        : (resolvedMaterial?.name ??
          (draft?.materialId ? materialLabelForId?.(draft.materialId) : null))
  const finishEditing = () => {
    if (!validation.success) {
      setShowErrors(true)
      focusInvoiceField(
        `${base}.${invoiceFieldPath(validation.error.issues[0].path)}`,
      )
      return
    }
    setShowErrors(false)
    setExpanded(false)
  }

  return (
    <section
      className={cn(
        'overflow-hidden rounded-xl border bg-card transition-colors',
        expanded ? 'border-primary/50' : 'border-border/60',
      )}
      aria-label={name}
    >
      <div className="flex flex-wrap items-center gap-2 p-4">
        <button
          type="button"
          className="flex min-w-0 flex-1 basis-full items-center gap-3 text-start sm:basis-56"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          aria-controls={`${base}.editor`}
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-xs text-muted-foreground">
            {materialNumber
              ? `M${materialNumber}`
              : String(orderNumber).padStart(2, '0')}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">
              {materialNumber
                ? `Material ${materialNumber}`
                : (thobe?.label ?? name)}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {fabric || 'Choose fabric and production location'}
              {draft?.materialAmount !== ''
                ? ` · ${draft?.materialAmount} m`
                : ''}
            </span>
          </span>
          <span
            className={cn(
              'hidden items-center gap-1 rounded-md px-2 py-1 text-xs sm:inline-flex',
              validation.success
                ? 'bg-primary/10 text-primary'
                : 'bg-muted text-muted-foreground',
            )}
          >
            {validation.success && <CheckIcon className="size-3" />}
            {expanded
              ? 'Editing'
              : validation.success
                ? 'Ready'
                : 'Needs details'}
          </span>
          <span className="shrink-0 text-sm font-semibold tabular-nums">
            {soldIn
              ? computedUrgentCharge
                ? `In package + ${CURRENCY} ${computedUrgentCharge.toFixed(2)}`
                : 'In package'
              : pricing && computedUrgentCharge !== ''
                ? `${CURRENCY} ${(pricing.total + computedUrgentCharge).toFixed(2)}`
                : '—'}
          </span>
          <ChevronDownIcon
            className={cn(
              'size-4 shrink-0 text-muted-foreground transition-transform',
              expanded && 'rotate-180',
            )}
          />
        </button>
        <div className="me-auto shrink-0 sm:me-0">
          <form.Field name={`${base}.isUrgent` as never}>
            {(field: any) => (
              <Field orientation="horizontal">
                <Switch.Root
                  id={field.name}
                  checked={field.state.value}
                  onCheckedChange={(checked) => {
                    field.handleChange(checked)
                    if (form.state.submissionAttempts > 0)
                      void form.validate('submit')
                  }}
                  onBlur={field.handleBlur}
                  className="inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-input outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring data-checked:bg-primary"
                >
                  <Switch.Thumb className="ms-0.5 block size-4 rounded-full bg-background shadow-sm transition-transform data-checked:translate-x-4 rtl:data-checked:-translate-x-4" />
                </Switch.Root>
                <FieldLabel htmlFor={field.name}>
                  Urgent <span className="sr-only">{name.toLowerCase()}</span>
                </FieldLabel>
              </Field>
            )}
          </form.Field>
        </div>
        {onDuplicate && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Duplicate order ${orderNumber}`}
            onClick={onDuplicate}
          >
            <CopyIcon className="size-4" />
          </Button>
        )}
        {removable && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onRemove}
            type="button"
            aria-label={`Remove ${name.toLowerCase()}`}
          >
            <XIcon className="size-4" />
          </Button>
        )}
      </div>
      <div id={`${base}.editor`} hidden={!expanded}>
        <div className="space-y-5 border-t border-border/50 p-4">
          <div className="space-y-3">
            <h4 className="text-sm font-semibold">Fabric &amp; production</h4>
            {soldIn && (
              <p className="text-xs text-muted-foreground">
                Included in {soldIn.name} ({fabricRangeLabel(soldIn)}). Designs
                are covered by the package price.
              </p>
            )}
            <form.Field name={`${base}.materialSource` as never}>
              {(field: any) => (
                <Field hidden={!!soldIn}>
                  <FieldLabel htmlFor={field.name}>
                    Material supplied by
                  </FieldLabel>
                  <SegmentedOptions
                    id={field.name}
                    options={
                      draft?.originalPricing?.inputs.materialSource ===
                      'unknown'
                        ? ['Unknown', 'Shop', 'Customer']
                        : ['Shop', 'Customer']
                    }
                    value={
                      field.state.value === 'unknown'
                        ? 'Unknown'
                        : field.state.value === 'customer'
                          ? 'Customer'
                          : 'Shop'
                    }
                    onChange={(label) => {
                      const source =
                        label === 'Unknown'
                          ? 'unknown'
                          : label === 'Customer'
                            ? 'customer'
                            : 'shop'
                      if (source === field.state.value) return
                      field.handleChange(source)
                      form.setFieldValue(
                        `${base}.materialId` as never,
                        '' as never,
                      )
                      form.setFieldValue(
                        `${base}.customerMaterialDescription` as never,
                        '' as never,
                      )
                      form.setFieldValue(
                        `${base}.materialLocationId` as never,
                        '' as never,
                      )
                      form.setFieldValue(
                        `${base}.customerMaterialBasePrice` as never,
                        '' as never,
                      )
                      setPickedMaterial(null)
                    }}
                  />
                </Field>
              )}
            </form.Field>
            <div
              className={cn(
                'grid gap-4 sm:grid-cols-2',
                materialSource === 'unknown'
                  ? 'lg:grid-cols-5'
                  : 'lg:grid-cols-6',
              )}
            >
              {materialSource === 'unknown' ? (
                <div className="lg:col-span-2">
                  <p className="text-sm font-medium">Unknown material</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Keep the recorded price. Choose Shop or Customer before
                    changing fabric or pricing.
                  </p>
                </div>
              ) : materialSource === 'customer' ? (
                <div className="lg:col-span-2">
                  <TextField
                    form={form}
                    name={`${base}.customerMaterialDescription`}
                    label="Customer fabric description"
                  />
                  <p className="mt-1 text-xs text-muted-foreground">
                    Customer material does not use shop stock.
                  </p>
                </div>
              ) : soldIn ? (
                <form.Field name={`${base}.materialId` as never}>
                  {(field: any) => (
                    <PackageFabricField
                      field={field}
                      soldIn={soldIn}
                      onPick={(material) => {
                        field.handleChange(material?.id ?? '')
                        form.setFieldValue(
                          `${base}.materialLocationId` as never,
                          '' as never,
                        )
                        setPickedMaterial(material)
                      }}
                    />
                  )}
                </form.Field>
              ) : (
                <form.Field name={`${base}.materialId` as never}>
                  {(field: any) => (
                    <Field
                      className="lg:col-span-2"
                      data-invalid={field.state.meta.errors.length > 0}
                    >
                      <FieldLabel htmlFor={field.name}>Material</FieldLabel>
                      <AsyncCombobox<Material>
                        id={field.name}
                        endpoint="/materials"
                        queryKey="invoice-order-material"
                        searchField={['name', 'sku']}
                        toOption={(material) => ({
                          value: material.id,
                          label: materialOptionLabel(material),
                        })}
                        getValueLabel={(id) =>
                          resolvedMaterial?.id === id
                            ? materialOptionLabel(resolvedMaterial)
                            : (materialLabelForId?.(id) ?? null)
                        }
                        value={field.state.value || null}
                        onValueChange={(value) => {
                          field.handleChange(value ?? '')
                          // "Material from" only lists this material's stock locations —
                          // drop a previously chosen one that may not stock it.
                          form.setFieldValue(
                            `${base}.materialLocationId` as never,
                            '' as never,
                          )
                        }}
                        onSelectRow={setPickedMaterial}
                        placeholder="Search material by name or SKU..."
                        emptyMessage="No materials found."
                      />
                      <FieldError errors={field.state.meta.errors} />
                      {resolvedMaterial && (
                        <p className="text-xs text-muted-foreground">
                          Available: {materialTotalStock(resolvedMaterial)}{' '}
                          {resolvedMaterial.unit}
                          {resolvedMaterial.locations.length > 0 &&
                            ` — ${resolvedMaterial.locations
                              .map(
                                (stock) =>
                                  `${stock.location}: ${stock.quantity}`,
                              )
                              .join(', ')}`}
                        </p>
                      )}
                    </Field>
                  )}
                </form.Field>
              )}

              {materialSource === 'shop' && (
                <form.Field name={`${base}.materialLocationId` as never}>
                  {(field: any) => {
                    const stockOptions: StockLocationOption[] =
                      resolvedMaterial?.locations
                        .filter(
                          (stock) =>
                            materialStockAvailable(stock) ||
                            stock.locationId === field.state.value,
                        )
                        .map((stock) => ({
                          id: stock.locationId,
                          name: stock.location,
                          quantity: stock.quantity,
                          unit: resolvedMaterial.unit,
                        })) ?? []
                    return (
                      <Field data-invalid={field.state.meta.errors.length > 0}>
                        <FieldLabel htmlFor={field.name}>
                          Material from
                        </FieldLabel>
                        <Combobox
                          items={stockOptions}
                          itemToStringLabel={stockOptionLabel}
                          isItemEqualToValue={(
                            a: StockLocationOption,
                            b: StockLocationOption,
                          ) => a.id === b.id}
                          value={
                            stockOptions.find(
                              (location) => location.id === field.state.value,
                            ) ?? null
                          }
                          onValueChange={(
                            location: StockLocationOption | null,
                          ) => field.handleChange(location?.id ?? '')}
                        >
                          <ComboboxInput
                            id={field.name}
                            placeholder="Search stock location..."
                            className="w-full"
                            showClear
                          />
                          <ComboboxContent>
                            <ComboboxEmpty>
                              {resolvedMaterial
                                ? 'This material has no stock available.'
                                : 'Pick a material first.'}
                            </ComboboxEmpty>
                            <ComboboxList>
                              {(location: StockLocationOption) => (
                                <ComboboxItem
                                  key={location.id}
                                  value={location}
                                >
                                  {stockOptionLabel(location)}
                                </ComboboxItem>
                              )}
                            </ComboboxList>
                          </ComboboxContent>
                        </Combobox>
                        <FieldError errors={field.state.meta.errors} />
                      </Field>
                    )
                  }}
                </form.Field>
              )}
              <form.Field name={`${base}.productionLocationId` as never}>
                {(field: any) => (
                  <Field data-invalid={field.state.meta.errors.length > 0}>
                    <FieldLabel htmlFor={field.name}>
                      Production branch
                    </FieldLabel>
                    <AsyncCombobox<Location>
                      id={field.name}
                      endpoint="/locations"
                      queryKey="invoice-production-branch"
                      searchField="name"
                      filters={PRODUCTION_FILTERS}
                      toOption={(location) => ({
                        value: location.id,
                        label: location.name,
                      })}
                      getValueLabel={(id) =>
                        locationLabelForId?.(id) ??
                        (id === preferredProduction?.id
                          ? preferredProduction.name
                          : null)
                      }
                      value={field.state.value || null}
                      onValueChange={(value) => {
                        setProductionChosen(true)
                        field.handleChange(value ?? '')
                      }}
                      placeholder="Search production location..."
                      emptyMessage="No active production locations found."
                    />
                    <FieldError errors={field.state.meta.errors} />
                  </Field>
                )}
              </form.Field>

              <NumberField
                form={form}
                name={`${base}.materialAmount`}
                label="Quantity (m)"
              />

              {materialSource === 'customer' && (
                <div className="space-y-1">
                  <NumberField
                    form={form}
                    name={`${base}.customerMaterialBasePrice`}
                    label={`Tailoring price (${CURRENCY})`}
                    min={0}
                    step={0.01}
                  />
                  <p className="text-xs text-muted-foreground">
                    {draft?.customerMaterialBasePrice !== ''
                      ? 'Agreed with the customer.'
                      : savedPricing
                        ? `Leave blank to keep ${savedPricing.basePrice.toFixed(2)}.`
                        : pricingRules?.customerMaterialBasePrice != null
                          ? `Leave blank for the standard ${pricingRules.customerMaterialBasePrice.toFixed(2)}.`
                          : 'Enter the price agreed with the customer.'}
                  </p>
                </div>
              )}

              <div className="space-y-2" hidden={!!soldIn}>
                <form.Field name={`${base}.price` as never}>
                  {(field: any) => (
                    <Field data-invalid={field.state.meta.errors.length > 0}>
                      <FieldLabel>Price incl. VAT ({CURRENCY})</FieldLabel>
                      <output
                        id={field.name}
                        tabIndex={-1}
                        aria-label={`Price incl. VAT (${CURRENCY})`}
                        className="text-sm font-semibold"
                      >
                        {pricing
                          ? `${CURRENCY} ${pricing.total.toFixed(2)}`
                          : '—'}
                      </output>
                      {pricing ? (
                        <p className="text-xs text-muted-foreground">
                          {pricing.tier
                            ? `${pricing.tier[0].toUpperCase()}${pricing.tier.slice(1)}`
                            : 'Tailoring'}
                          : {pricing.base.toFixed(2)} + designs:{' '}
                          {pricing.designCost.toFixed(2)}
                        </p>
                      ) : (
                        <p
                          role={
                            designError || materialError ? 'alert' : undefined
                          }
                          className="text-xs text-muted-foreground"
                        >
                          {designError || materialError
                            ? 'Could not load pricing. Reload to try again.'
                            : materialSource === 'customer' &&
                                pricingRules?.customerMaterialBasePrice == null
                              ? 'Enter a tailoring price.'
                              : 'Choose a priced material, quantity and valid designs.'}
                        </p>
                      )}
                      <FieldError errors={field.state.meta.errors} />
                    </Field>
                  )}
                </form.Field>
                {!soldIn && <GrossVatHint gross={computedPrice} />}
              </div>
              {draft?.isUrgent && (
                <div className="space-y-1.5">
                  <Label>Urgent charge incl. VAT ({CURRENCY})</Label>
                  <output
                    id={`${base}.urgentCharge`}
                    tabIndex={-1}
                    aria-label={`Urgent charge incl. VAT (${CURRENCY})`}
                    className="block text-sm font-semibold"
                  >
                    {draft.urgentCharge === ''
                      ? '—'
                      : `${CURRENCY} ${draft.urgentCharge.toFixed(2)}`}
                  </output>
                  <p className="text-xs text-muted-foreground">
                    {computedUrgentCharge === ''
                      ? 'Urgent pricing is unavailable. Contact an administrator.'
                      : 'Applied automatically for this order.'}
                  </p>
                  <form.Field name={`${base}.urgentCharge` as never}>
                    {(field: any) => (
                      <FieldError errors={field.state.meta.errors} />
                    )}
                  </form.Field>
                </div>
              )}
            </div>
            {draft?.originalOrderId && !preservePricing && (
              <p className="text-xs text-muted-foreground">
                Current pricing applies.
              </p>
            )}
          </div>
          {materialNumber > 0 && draft ? (
            <div className="space-y-1">
              <h4 className="text-sm font-semibold">Design details</h4>
              <p className="text-xs text-muted-foreground">
                Same designs as order {orderNumber}
                {hasAnyDesign(designValuesFrom(draft))
                  ? `: ${describeDesigns(designValuesFrom(draft), designOptions)}.`
                  : '.'}{' '}
                Change them on order {orderNumber}.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={keepOwnDesigns}
              >
                <UnlinkIcon className="size-3.5" />
                Use its own designs
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">Design details</h4>
                {draft && (
                  <div className="flex flex-wrap gap-2">
                    <SameDesignMenu
                      orderName={name}
                      targets={linkTargets}
                      options={designOptions}
                      onFollow={followDesigns}
                    />
                    <RecentDesigns
                      designs={recentDesigns}
                      options={designOptions}
                      // Only a catalog that loaded can say what is still offered.
                      catalogReady={!designLoading && !designError}
                      current={draft}
                      onUse={applyDesigns}
                    />
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {DESIGN_SLOT_LABELS.map(([field, label]) => (
                  <DesignPicker
                    key={field}
                    form={form}
                    name={`${base}.${field}`}
                    category={DESIGN_SLOTS[field]}
                    label={label}
                    options={designOptions}
                  />
                ))}
              </div>
              {designLoading && (
                <p className="text-xs text-muted-foreground">
                  Loading design options...
                </p>
              )}
            </div>
          )}
          <div className="space-y-2">
            {!showNotes && !draft?.moreDetails && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-dashed"
                aria-expanded={false}
                aria-controls={`${base}.moreDetails`}
                onClick={() => {
                  // The note box is already mounted, only hidden: show it,
                  // then move the cursor into it.
                  flushSync(() => setShowNotes(true))
                  document.getElementById(`${base}.moreDetails`)?.focus()
                }}
              >
                <NotebookPenIcon className="size-3.5" />
                Add a note
              </Button>
            )}
            <div hidden={!showNotes && !draft?.moreDetails}>
              <form.Field name={`${base}.moreDetails` as never}>
                {(field: any) => (
                  <div className="space-y-1.5">
                    <Label htmlFor={field.name}>More Details</Label>
                    <Textarea
                      id={field.name}
                      placeholder="e.g. double stitching on hem, rush order for Eid..."
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(event) =>
                        field.handleChange(event.target.value)
                      }
                    />
                  </div>
                )}
              </form.Field>
            </div>
          </div>
          {showErrors && !validation.success && (
            <div role="alert" className="space-y-1 text-sm text-destructive">
              {validation.error.issues.map((issue, index) => (
                <p key={index}>{issue.message}</p>
              ))}
            </div>
          )}
          <div className="flex justify-end border-t pt-4">
            <Button type="button" onClick={finishEditing}>
              Done editing
            </Button>
          </div>
        </div>
      </div>
    </section>
  )
}
