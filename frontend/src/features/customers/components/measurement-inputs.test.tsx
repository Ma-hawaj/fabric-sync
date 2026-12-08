import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { useForm } from '@tanstack/react-form'
import { MeasurementFields } from './measurement-fields'
import { createEmptyMeasurement } from '../types/measurement-form'

function Harness() {
  const form = useForm({
    defaultValues: {
      measurement: {
        ...createEmptyMeasurement(),
        frontHeight: 41.5,
        neckSize: 15.125,
        armhole: 22.5,
        armholeSecond: 33.25,
      },
    },
  })
  return (
    <form>
      <MeasurementFields form={form} basePath="measurement" history={[]} />
    </form>
  )
}

describe('MeasurementFields', () => {
  // The browser silently refuses to submit a form holding an input it deems
  // invalid, and Base UI's number input is hidden, so no message ever shows.
  it('lets a form with fractional measurements submit', () => {
    const { container } = render(<Harness />)
    expect(container.querySelector('form')?.checkValidity()).toBe(true)
  })
})
