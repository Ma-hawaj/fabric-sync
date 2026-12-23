import { linkDesignGroups } from './order-materials'
import type { Customer } from '@/features/customers/types/customers'
import { customerOptionLabel } from '@/features/customers/lib/customer-picker'
import type { MeasurementDraft } from '@/features/customers/types/measurement-form'
import type { Material } from '../types/materials'
import type { Product } from '@/features/products/types/product'
import type { InvoiceEdit, InvoiceEditMeasurement } from '../types/invoice-edit'
import { packageDraftFromEdit } from './invoice-packages'
import type {
  GiftCardRedemptionDraft,
  InvoiceCustomerDraft,
  InvoiceFormValues,
  InvoiceGiftCardDraft,
  InvoiceOrderDraft,
  InvoiceProductDraft,
} from '../types/invoice-form'

function nullToBlank(value: string | null): string {
  return value ?? ''
}

function measurementToDraft(
  measurement: InvoiceEditMeasurement,
  measurementId: string | null,
): MeasurementDraft {
  return {
    loadedFromId: measurementId,
    date: measurement.date,
    type: nullToBlank(measurement.type),
    fit: nullToBlank(measurement.fit),
    frontHeight: measurement.frontHeight ?? '',
    backHeight: measurement.backHeight ?? '',
    chest: measurement.chest ?? '',
    waist: measurement.waist ?? '',
    hip: measurement.hip ?? '',
    shoulder: measurement.shoulder ?? '',
    shoulderDown: measurement.shoulderDown ?? '',
    sleeveLength: measurement.sleeveLength ?? '',
    neckSize: measurement.neckSize ?? '',
    openHand: measurement.openHand ?? '',
    chestUp: measurement.chestUp ?? '',
    cuffWidth: measurement.cuffWidth ?? '',
    cuffSize: measurement.cuffSize ?? '',
    neckWidth: measurement.neckWidth ?? '',
    armhole: measurement.armhole ?? '',
    foWidth: measurement.foWidth ?? '',
    fo: measurement.fo ?? '',
    sleeveHalf: measurement.sleeveHalf ?? '',
    openFold: measurement.openFold ?? '',
    bottom: measurement.bottom ?? '',
    bottomFold: measurement.bottomFold ?? '',
    fullBody: measurement.fullBody ?? '',
    frontPocketLength: measurement.frontPocketLength ?? '',
    frontPocketLengthByWidth: nullToBlank(measurement.frontPocketLengthByWidth),
    sidePocket: measurement.sidePocket ?? '',
    sidePocketLengthByWidth: nullToBlank(measurement.sidePocketLengthByWidth),
    mobilePocketLengthByWidth: nullToBlank(
      measurement.mobilePocketLengthByWidth,
    ),
  }
}

/**
 * Rows the pickers handed over on the way in, rebuilt from the edit payload
 * so the form opens labelled the way it was saved: picker display text,
 * summary line labels, the "Made At" options, and the availability hints all
 * read off these without a second query.
 */
export interface InvoiceEditSeeds {
  customers: Map<string, Customer>
  materials: Map<string, Material>
  products: Map<string, Product>
  customerLabels: Map<string, string>
  materialLabels: Map<string, string>
  productLabels: Map<string, string>
  locationLabels: Map<string, string>
  soldFromBranchName: string
}

/**
 * Restore saved lines, prices, tender, and picker labels into an editable draft.
 * Redemption tax provenance is retained for the preview, not sent as a tax override.
 */
export function mapInvoiceEditToForm(edit: InvoiceEdit): {
  values: InvoiceFormValues
  seeds: InvoiceEditSeeds
} {
  const seeds: InvoiceEditSeeds = {
    customers: new Map(),
    materials: new Map(),
    products: new Map(),
    customerLabels: new Map(),
    materialLabels: new Map(),
    productLabels: new Map(),
    locationLabels: new Map(),
    soldFromBranchName: '',
  }

  if (edit.branchId) {
    seeds.locationLabels.set(edit.branchId, edit.branchName ?? '')
  }
  if (edit.issuingBranchId) {
    seeds.locationLabels.set(edit.issuingBranchId, edit.issuingBranchName ?? '')
  }

  const customers: InvoiceCustomerDraft[] = edit.customers.map((block) => {
    seeds.customers.set(block.existingCustomerId, {
      id: block.existingCustomerId,
      customerNumber: block.customerNumber,
      name: block.customerName,
      mobileNo: block.customerMobileNo,
      address: block.customerAddress ?? null,
      measurements: [],
      invoices: [],
    })
    seeds.customerLabels.set(
      block.existingCustomerId,
      customerOptionLabel({
        customerNumber: block.customerNumber,
        name: block.customerName,
        mobileNo: block.customerMobileNo,
      }),
    )

    const orders: InvoiceOrderDraft[] = block.orders.map((line) => {
      if (line.materialId && !seeds.materials.has(line.materialId)) {
        seeds.materials.set(line.materialId, {
          id: line.materialId,
          name: line.materialName,
          sku: null,
          unit: line.materialUnit,
          family: null,
          juniorPrice: null,
          normalPrice: null,
          largePrice: null,
          locations:
            line.materialLocationId == null
              ? []
              : [
                  {
                    locationId: line.materialLocationId,
                    location: line.materialLocationName ?? '',
                    quantity: line.stockQuantity ?? 0,
                  },
                ],
        })
      }
      if (line.materialId && line.materialLocationId) {
        const material = seeds.materials.get(line.materialId)
        if (
          material &&
          !material.locations.some(
            (stock) => stock.locationId === line.materialLocationId,
          )
        ) {
          material.locations.push({
            locationId: line.materialLocationId,
            location: line.materialLocationName ?? '',
            quantity: line.stockQuantity ?? 0,
          })
        }
      }
      if (line.materialId)
        seeds.materialLabels.set(line.materialId, line.materialName)
      if (line.materialLocationId)
        seeds.locationLabels.set(
          line.materialLocationId,
          line.materialLocationName ?? '',
        )
      if (line.productionLocationId) {
        seeds.locationLabels.set(
          line.productionLocationId,
          line.productionLocationName ?? '',
        )
      }

      const inputs = {
        materialSource: line.materialSource,
        materialId: line.materialId ?? '',
        customerMaterialBasePrice:
          line.materialSource === 'customer' ? line.basePrice : ('' as const),
        materialAmount: line.materialAmount,
        thobeType: nullToBlank(line.thobeType),
        fPocket: nullToBlank(line.fPocket),
        sPocket: nullToBlank(line.sPocket),
        collar: nullToBlank(line.collar),
        sleeve: nullToBlank(line.sleeve),
        patti: nullToBlank(line.patti),
        emd: nullToBlank(line.emd),
        isUrgent: line.isUrgent,
      }
      return {
        key: crypto.randomUUID(),
        originalOrderId: line.originalOrderId,
        packageKey: line.packageKey ?? undefined,
        originalPricing: {
          inputs,
          basePrice: line.basePrice,
          price: line.price,
          urgentCharge: line.urgentCharge,
        },
        thobeType: nullToBlank(line.thobeType),
        fPocket: nullToBlank(line.fPocket),
        sPocket: nullToBlank(line.sPocket),
        collar: nullToBlank(line.collar),
        sleeve: nullToBlank(line.sleeve),
        patti: nullToBlank(line.patti),
        emd: nullToBlank(line.emd),
        moreDetails: nullToBlank(line.moreDetails),
        materialSource: line.materialSource,
        customerMaterialDescription: line.customerMaterialDescription ?? '',
        customerMaterialBasePrice: inputs.customerMaterialBasePrice,
        materialId: line.materialId ?? '',
        materialAmount: line.materialAmount,
        materialLocationId: line.materialLocationId ?? '',
        productionLocationId: line.productionLocationId ?? '',
        price: line.price,
        isUrgent: line.isUrgent,
        urgentCharge: line.urgentCharge,
      }
    })

    return {
      key: crypto.randomUUID(),
      mode: 'existing',
      existingCustomerId: block.existingCustomerId,
      name: '',
      mobileNo: '',
      address: '',
      measurement: measurementToDraft(block.measurement, block.measurementId),
      // One design saved in several materials is one order on the form again.
      orders: linkDesignGroups(
        orders,
        block.orders.map((line) => line.designGroup),
      ),
    }
  })

  // Every product line sells from one "Sold From" location — the create form
  // stamps a single branch onto all of them, so the edit reads it back off
  // the first line that names one.
  const productBranch =
    edit.products.find((line) => line.branchId)?.branchId ?? ''
  const soldFrom = edit.products.find((line) => line.branchId)
  seeds.soldFromBranchName = soldFrom?.branchName ?? ''
  if (soldFrom?.branchId) {
    seeds.locationLabels.set(soldFrom.branchId, soldFrom.branchName ?? '')
  }

  const products: InvoiceProductDraft[] = edit.products.map((line) => {
    if (line.productId && !seeds.products.has(line.productId)) {
      seeds.products.set(line.productId, {
        id: line.productId,
        name: line.productName,
        sku: null,
        unitPrice: line.unitPrice,
        isActive: true,
        locations:
          line.branchId == null
            ? []
            : [
                {
                  locationId: line.branchId,
                  location: line.branchName ?? '',
                  quantity: line.stockQuantity ?? 0,
                },
              ],
      })
    }
    if (line.productId) {
      seeds.productLabels.set(line.productId, line.productName)
    }

    return {
      key: crypto.randomUUID(),
      originalItemId: line.originalItemId,
      productId: line.productId ?? '',
      quantity: line.quantity,
      unitPrice: line.unitPrice,
    }
  })

  const materials = edit.materials.map((line) => {
    if (line.materialId) {
      const material = seeds.materials.get(line.materialId) ?? {
        id: line.materialId,
        name: line.materialName,
        sku: null,
        family: null,
        juniorPrice: null,
        normalPrice: null,
        largePrice: null,
        unit: line.unit,
        locations: [],
      }
      if (
        line.branchId &&
        !material.locations.some((stock) => stock.locationId === line.branchId)
      ) {
        material.locations.push({
          locationId: line.branchId,
          location: line.branchName ?? '',
          quantity: line.stockQuantity ?? 0,
        })
      }
      seeds.materials.set(line.materialId, material)
      seeds.materialLabels.set(line.materialId, line.materialName)
    }
    if (line.branchId)
      seeds.locationLabels.set(line.branchId, line.branchName ?? '')
    return {
      key: crypto.randomUUID(),
      originalItemId: line.originalItemId,
      materialId: line.materialId ?? '',
      branchId: line.branchId ?? '',
      quantity: line.quantity,
      unitPrice: line.unitPrice,
    }
  })

  const giftCards: InvoiceGiftCardDraft[] = edit.giftCards.map((line) => ({
    key: crypto.randomUUID(),
    code: line.code,
    amount: line.amount,
    boughtFor: line.boughtFor ?? '',
    recipientPhone: line.recipientPhone ?? '',
    expiresOn: line.expiresOn ?? '',
  }))

  const redemptions: GiftCardRedemptionDraft[] = edit.giftCardRedemptions.map(
    (line) => ({
      key: crypto.randomUUID(),
      code: line.code,
      originalCode: line.code,
      amount: line.amount,
      taxedAtIssue: line.taxedAtIssue,
    }),
  )

  // Payments already taken come along for the read-only summary — the
  // backend ignores them on save and keeps the ledger untouched.
  const payments = edit.payments.map((payment) => ({
    key: crypto.randomUUID(),
    amount: payment.amount,
    paymentType: payment.paymentType ?? '',
  }))

  const packages = edit.packages.map((sold) => {
    const { branchName, branchId, ...item } = sold
    if (branchId) seeds.locationLabels.set(branchId, branchName ?? '')
    return {
      ...item,
      ...packageDraftFromEdit(sold),
      branchId: branchId ?? '',
    }
  })

  const values: InvoiceFormValues = {
    expectedVatRate: edit.vatRate,
    deliveryCharge: edit.deliveryCharge ?? 0,
    targetDate: edit.targetDate ?? '',
    collectionMethod: edit.collectionMethod,
    receivingBranch: edit.branchId ?? '',
    issuingBranch: edit.issuingBranchId ?? '',
    customerId: edit.customerId ?? '',
    productBranch,
    // A zero discount reads as blank, the way a fresh form does — the payload
    // maps blanks back to zero on save.
    discount: edit.discount === 0 ? '' : edit.discount,
    discountUnit: edit.discountUnit,
    payments,
    customers,
    packages,
    products,
    materials,
    giftCards,
    redemptions,
  }

  return { values, seeds }
}
