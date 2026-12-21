import { z } from 'zod'
import type { MeasurementDraft } from '../types/measurement-form'
import { MEASUREMENT_TYPES } from '../types/measurement-form'

// Numeric and text measurement fields have no validation rules — every one
// is optional free text/numbers — so there's nothing for zod to check there
// and `z.custom` keeps the real MeasurementDraft type flowing through without
// enumerating them. The record-level type and fit are required instead,
// checked in the superRefine below.
const measurementDraftSchema = z.custom<MeasurementDraft>()

const MEASUREMENT_TYPE_VALUES = MEASUREMENT_TYPES as readonly string[]

export const customerIdentitySchema = z.object({
  name: z.string().trim().min(1, 'Enter a full name.'),
  mobileNo: z.string().trim().min(1, 'Enter a phone number.'),
})

/**
 * Type and fit describe the record itself, so they are the only measurement
 * fields a form requires — legacy snapshots predate them and arrive blank, to
 * be entered on the next save. Shared by every form that records a visit.
 */
function checkMeasurementRecord(
  measurement: MeasurementDraft,
  ctx: z.RefinementCtx,
) {
  if (!MEASUREMENT_TYPE_VALUES.includes(measurement.type)) {
    ctx.addIssue({
      code: 'custom',
      message: 'Pick a measurement type.',
      path: ['measurement', 'type'],
    })
  }
  if (!measurement.fit.trim()) {
    ctx.addIssue({
      code: 'custom',
      message: 'Enter a fit.',
      path: ['measurement', 'fit'],
    })
  }
}

/**
 * A typed customer number: blank (assign the next one) or a positive whole
 * number, with or without the `C-` prefix staff see everywhere else.
 */
export function parseCustomerNumber(value: string): number | null {
  const digits = value.trim().replace(/^c-?/i, '')
  if (!digits) return null
  return /^\d+$/.test(digits) && Number(digits) > 0 ? Number(digits) : NaN
}

export const customerFormSchema = customerIdentitySchema
  .extend({
    customerNumber: z
      .string()
      .refine((value) => !Number.isNaN(parseCustomerNumber(value)), {
        message: 'Enter a whole number above zero, or leave it blank.',
      }),
    whatsappNotificationsEnabled: z.boolean(),
    address: z.string(),
    addMeasurement: z.boolean(),
    measurement: measurementDraftSchema,
  })
  .superRefine((value, ctx) => {
    if (!value.addMeasurement) return
    checkMeasurementRecord(value.measurement, ctx)
  })

/** The update-measurements page: one new visit for an existing customer. */
export const measurementRecordSchema = z
  .object({ measurement: measurementDraftSchema })
  .superRefine((value, ctx) => {
    checkMeasurementRecord(value.measurement, ctx)
  })
