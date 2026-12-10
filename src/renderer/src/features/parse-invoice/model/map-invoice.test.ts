import { describe, expect, it } from 'vitest'
import { mapInvoice } from './map-invoice'

describe('mapInvoice — vision model output → payment form', () => {
  it('maps a clean JSON reply', () => {
    const text = JSON.stringify({
      vendor: ' Hetzner ',
      amount_due: 49.9,
      due_date: '2026-04-30',
      invoice_number: ' INV-7 ',
      currency: 'eur'
    })
    expect(mapInvoice(text)).toEqual({
      type: 'one-time',
      vendor: 'Hetzner',
      amount: 49.9,
      date: '2026-04-30',
      note: 'Invoice INV-7 · EUR'
    })
  })

  it('extracts JSON wrapped in prose or code fences', () => {
    const text = 'Sure! Here it is:\n```json\n{"vendor":"Figma","amount_due":"$1,200.50"}\n```'
    expect(mapInvoice(text)).toMatchObject({ vendor: 'Figma', amount: 1200.5 })
  })

  it('falls back to the invoice date and ISO date inside free text', () => {
    expect(mapInvoice('{"date":"issued 2026-01-09 at noon"}').date).toBe('2026-01-09')
  })

  it('drops unusable fields instead of guessing', () => {
    expect(mapInvoice('{"vendor":"  ","amount_due":"n/a","due_date":"soon"}')).toEqual({
      type: 'one-time'
    })
    expect(mapInvoice('{"amount_due":"-5"}').amount).toBeUndefined()
  })

  it('returns an empty one-time prefill for non-JSON output', () => {
    expect(mapInvoice('I cannot read this image.')).toEqual({ type: 'one-time' })
    expect(mapInvoice('')).toEqual({ type: 'one-time' })
  })
})
