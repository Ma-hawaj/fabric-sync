import type { LabelItem } from '@/components/barcode/print-labels-dialog'
import { materialEditValues } from './material-edit-schema'
import type { MaterialEditValues } from './material-edit-schema'
import type { Material } from '../types/inventory'

/**
 * A fabric's label: its name (with the family, so colours of one family can be
 * told apart on the shelf) and its SKU barcode. No price — fabric has three
 * tiers, chosen by the garment.
 */
export function materialLabelItem(material: Material): LabelItem {
  const name =
    material.family && !material.name.startsWith(material.family)
      ? `${material.family} · ${material.name}`
      : material.name
  return { id: material.id, name, sku: material.sku }
}

/**
 * The update body that sets a SKU and leaves everything else as it is: the
 * edit form's own starting values, so a colour that follows its family's
 * price keeps following it.
 */
export function materialWithSku(
  material: Material,
  sku: string,
): MaterialEditValues {
  return { ...materialEditValues(material), sku }
}
