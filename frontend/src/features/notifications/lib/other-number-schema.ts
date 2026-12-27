import { isValidPhoneNumber } from 'react-phone-number-input'
import { z } from 'zod'

export const otherNumberSchema = z.object({
  mobile: z
    .string()
    .trim()
    .refine(
      (value) => isValidPhoneNumber(value),
      'Enter a valid phone number.',
    ),
})
