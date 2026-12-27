import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  generateMeasurementsHtml,
  printMeasurements,
} from './print-measurements'
import type { Customer, Measurement } from '../types/customers'

const customer: Customer = {
  id: 'cust-1',
  customerNumber: 23,
  name: 'Ahmed Ali',
  mobileNo: '+973 3300 1234',
  measurements: [],
  invoices: [],
}

const measurement: Measurement = {
  id: 'm-1',
  customerId: 'cust-1',
  readableId: 'C-23-001',
  date: new Date('2026-08-26'),
  frontHeight: 48,
  shoulder: 18,
  chest: 42,
  sleeveLength: '25',
  foWidth: 3,
  frontPocketLengthByWidth: '12×8',
  sidePocket: 9,
}

describe('generateMeasurementsHtml', () => {
  it('prints fraction symbols in the diagram and grid, preserving text and other decimals', () => {
    const html = generateMeasurementsHtml(customer, {
      ...measurement,
      chest: 42.5,
      waist: 30.125,
      neckWidth: 7.13,
      frontPocketLengthByWidth: '<12.5×8>',
    })
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const svgValues = [...doc.querySelectorAll('text.thob-value')].map(
      (el) => el.textContent,
    )
    const gridValues = [...doc.querySelectorAll('.measurement-grid .num')].map(
      (el) => el.textContent,
    )
    for (const value of ['42 ½', '30 ⅛', '7.13', '<12.5×8>']) {
      expect(svgValues).toContain(value)
      expect(gridValues).toContain(value)
    }
    expect(html).toContain('&lt;12.5×8&gt;')
    expect(html).toContain('direction="ltr"')
  })

  it('includes the customer name and phone', () => {
    const html = generateMeasurementsHtml(customer, measurement)

    expect(html).toContain('Ahmed Ali')
    expect(html).toContain('+973 3300 1234')
    const document = new DOMParser().parseFromString(html, 'text/html')
    expect(document.querySelector('.doc-number')?.textContent).toBe('C-23-001')
  })

  it('includes the measurement date', () => {
    const html = generateMeasurementsHtml(customer, measurement)

    expect(html).toContain('26 Aug 2026')
  })

  it('includes measurement group headings', () => {
    const html = generateMeasurementsHtml(customer, measurement)

    expect(html).toContain('Body Dimensions')
    expect(html).toContain('Pockets')
    expect(html).toContain('Style &amp; Finishing')
    expect(html).toContain('Recorded')
  })

  it('draws the recorded values on a single thobe sheet', () => {
    const html = generateMeasurementsHtml(customer, measurement)

    expect((html.match(/viewBox="0 -32 800 667"/g) ?? []).length).toBe(1)
    expect(html).toContain('Thobe Sheet')
    expect(html).toContain('aria-label="Thobe measurement sheet"')
    // Values print as plain numbers at their slots, with no unit.
    expect(html).toContain('>48</text>')
    expect(html).toContain('>42</text>')
    expect(html).toContain('12×8')
    // The yoke circle doubles as the full-body anchor: hidden here since
    // fullBody wasn't recorded.
    expect(html).not.toContain('cx="567.5" cy="88"')
  })

  it('styles the sheet values like the printed order sheet', () => {
    const html = generateMeasurementsHtml(customer, {
      ...measurement,
      neckSize: 16.5,
    })
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const neck = [...doc.querySelectorAll('text.thob-value')].filter(
      (el) => el.textContent === '16 ½',
    )

    // A white halo behind the value, both enlarged and nudged left.
    expect(neck.map((el) => el.classList.contains('thob-halo'))).toEqual([
      true,
      false,
    ])
    for (const el of neck) {
      expect(el.getAttribute('x')).toBe('258')
      expect(el.getAttribute('font-size')).toBe('21.6')
      expect(el.querySelector('.thob-frac')?.textContent).toBe('½')
    }
  })

  it('skips unrecorded fields on the sheet', () => {
    const html = generateMeasurementsHtml(customer, measurement)

    // Waist was never recorded: no slot value for it on the sheet.
    expect(html).not.toContain('>96</text>')
  })

  it('prints in English only, left to right', () => {
    const html = generateMeasurementsHtml(
      { ...customer, nameArabic: 'أحمد علي' },
      { ...measurement, type: 'Bahraini', fit: 'Regular' },
    )
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const labels = [
      ...doc.querySelectorAll('.measurement-grid .m span:first-child'),
    ].map((el) => el.textContent)

    expect(html).not.toMatch(/\p{Script=Arabic}/u)
    expect(doc.documentElement.dir).toBe('ltr')
    expect(doc.querySelector('.company-name')?.textContent.trim()).toBe(
      'Ahmed Ali',
    )
    for (const label of ['Front Height', 'Chest', 'Sleeve Length', 'Type']) {
      expect(labels).toContain(label)
    }
  })
})

function stubIframeBehaviour() {
  const print = vi.fn()
  const originalSrcdoc = Object.getOwnPropertyDescriptor(
    HTMLIFrameElement.prototype,
    'srcdoc',
  )

  Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', {
    configurable: true,
    set(this: HTMLIFrameElement, value: string) {
      this.setAttribute('srcdoc', value)
      setTimeout(() => this.dispatchEvent(new Event('load')), 0)
    },
    get(this: HTMLIFrameElement) {
      return this.getAttribute('srcdoc') ?? ''
    },
  })

  vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue(
    {
      print,
      focus: vi.fn(),
      addEventListener: vi.fn(),
      document: { fonts: { ready: Promise.resolve() }, images: [] },
    } as unknown as Window,
  )

  return {
    print,
    restore: () => {
      if (originalSrcdoc) {
        Object.defineProperty(
          HTMLIFrameElement.prototype,
          'srcdoc',
          originalSrcdoc,
        )
      }
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('printMeasurements', () => {
  it('prints the generated HTML in a hidden iframe', async () => {
    const { print, restore } = stubIframeBehaviour()

    await printMeasurements(customer, measurement)

    const frame = document.querySelector('iframe')
    expect(frame).toBeTruthy()
    expect(frame?.getAttribute('srcdoc')).toContain('Ahmed Ali')
    expect(frame?.style.visibility).toBe('hidden')
    expect(print).toHaveBeenCalled()

    restore()
  })
})
