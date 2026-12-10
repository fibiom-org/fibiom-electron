import { describe, expect, it } from 'vitest'
import {
  formatPaymentField,
  summarizeEmployeeChanges,
  summarizePaymentChanges
} from './finance-compute'
import { normalizePlanPeriod, planPeriodStorageKey, quarterStartMonth } from './finance-plan-period'
import type { Payment } from './finance-types'

const payment: Payment = {
  id: 'p',
  projectId: '1',
  direction: 'expense',
  vendor: 'AWS',
  amount: 10,
  type: 'recurring',
  category: 'SaaS',
  date: null,
  billingDay: 1,
  note: null,
  deletedAt: null,
  history: [],
  createdAt: ''
}

describe('main-process finance helpers', () => {
  it('formats empty values as a dash', () => {
    expect(formatPaymentField(null)).toBe('—')
    expect(formatPaymentField('')).toBe('—')
    expect(formatPaymentField(0)).toBe('0')
  })

  it('summarises payment edits in field order', () => {
    expect(summarizePaymentChanges(payment, { ...payment, vendor: 'GCP', billingDay: null })).toBe(
      'vendor: AWS → GCP, billing day: 1 → —'
    )
    expect(summarizePaymentChanges(payment, { ...payment })).toBeNull()
  })

  it('summarises employee edits', () => {
    const e = {
      id: 'e',
      projectId: '1',
      name: 'Ann',
      salary: 1,
      deletedAt: null,
      history: [],
      createdAt: ''
    }
    expect(summarizeEmployeeChanges(e, { name: 'Ann', salary: 2 })).toBe('salary: 1 → 2')
  })

  it('normalises plan periods like the renderer does', () => {
    expect(quarterStartMonth(9)).toBe(7)
    expect(normalizePlanPeriod({ granularity: 'quarter', month: 9, year: 2026 }).month).toBe(7)
    expect(planPeriodStorageKey({ granularity: 'quarter', month: 9, year: 2026 })).toBe(
      'quarter:2026:7'
    )
  })
})
