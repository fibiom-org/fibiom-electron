import { describe, expect, it } from 'vitest'
import { paymentFormSchema, toPaymentInput } from './payment-form-schema'

const base = { vendor: 'AWS', amount: '49.99', category: 'SaaS' }
const errors = (input: unknown) =>
  paymentFormSchema
    .safeParse(input)
    .error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? []

describe('payment form validation (zod)', () => {
  it('accepts a recurring payment with a billing day, coercing strings to numbers', () => {
    const parsed = paymentFormSchema.parse({ ...base, type: 'recurring', billingDay: '5' })
    expect(parsed).toMatchObject({ amount: 49.99, billingDay: 5 })
  })

  it('requires a date for one-time and a billing day for recurring payments', () => {
    expect(errors({ ...base, type: 'one-time' })).toEqual([
      'date: Date is required for one-time payments'
    ])
    expect(errors({ ...base, type: 'recurring', billingDay: '' })).toEqual([
      'billingDay: Billing day is required for recurring payments'
    ])
  })

  it('rejects empty vendor, non-positive amounts and billing days past the 28th', () => {
    expect(errors({ ...base, vendor: '  ', type: 'one-time', date: '2026-01-01' })).toContain(
      'vendor: Vendor is required'
    )
    expect(errors({ ...base, amount: '0', type: 'one-time', date: '2026-01-01' })).toContain(
      'amount: Amount must be greater than 0'
    )
    expect(errors({ ...base, type: 'recurring', billingDay: '31' }).length).toBeGreaterThan(0)
  })

  it('requires a custom name when the category is "Other"', () => {
    expect(
      errors({
        ...base,
        category: 'Other',
        customCategory: ' ',
        type: 'one-time',
        date: '2026-01-01'
      })
    ).toEqual(['customCategory: Category is required'])
  })

  it('converts form values to the API payload', () => {
    const recurring = paymentFormSchema.parse({
      ...base,
      type: 'recurring',
      billingDay: '3',
      date: '2026-01-01',
      note: '  '
    })
    expect(toPaymentInput(recurring, 'expense')).toEqual({
      direction: 'expense',
      vendor: 'AWS',
      amount: 49.99,
      type: 'recurring',
      category: 'SaaS',
      date: null,
      billingDay: 3,
      note: null
    })
    const custom = paymentFormSchema.parse({
      ...base,
      category: 'Other',
      customCategory: ' Legal ',
      type: 'one-time',
      date: '2026-02-02'
    })
    expect(toPaymentInput(custom, 'income')).toMatchObject({
      category: 'Legal',
      date: '2026-02-02',
      billingDay: null
    })
  })
})
