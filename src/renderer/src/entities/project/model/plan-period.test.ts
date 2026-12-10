import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  expandPlanPeriodToMonths,
  formatPlanPeriodLabel,
  isPlanPeriodCurrent,
  isPlanPeriodPast,
  normalizePlanPeriod,
  planPeriodEquals,
  planPeriodStorageKey,
  quarterNumber,
  quarterStartMonth
} from './plan-period'

const q = (month: number, year = 2026) => ({ granularity: 'quarter' as const, month, year })
const m = (month: number, year = 2026) => ({ granularity: 'month' as const, month, year })

describe('plan periods', () => {
  it('maps any month to its quarter', () => {
    expect([1, 2, 3, 4, 6, 7, 12].map(quarterStartMonth)).toEqual([1, 1, 1, 4, 4, 7, 10])
    expect([1, 4, 8, 12].map(quarterNumber)).toEqual([1, 2, 3, 4])
  })

  it('normalises quarters to their first month and leaves months alone', () => {
    expect(normalizePlanPeriod(q(5))).toEqual(q(4))
    expect(normalizePlanPeriod(m(5))).toEqual(m(5))
  })

  it('builds the same storage key for any month of a quarter', () => {
    expect(planPeriodStorageKey(q(11))).toBe('quarter:2026:10')
    expect(planPeriodStorageKey(q(12))).toBe(planPeriodStorageKey(q(10)))
    expect(planPeriodStorageKey(m(11))).toBe('month:2026:11')
  })

  it('expands quarters to three months', () => {
    expect(expandPlanPeriodToMonths(q(8))).toEqual([
      { month: 7, year: 2026 },
      { month: 8, year: 2026 },
      { month: 9, year: 2026 }
    ])
    expect(expandPlanPeriodToMonths(m(2))).toEqual([{ month: 2, year: 2026 }])
  })

  it('labels quarters as Qn YYYY', () => {
    expect(formatPlanPeriodLabel(q(12))).toBe('Q4 2026')
    expect(formatPlanPeriodLabel(m(3))).toContain('2026')
  })

  it('compares periods field by field', () => {
    expect(planPeriodEquals(m(1), m(1))).toBe(true)
    expect(planPeriodEquals(m(1), q(1))).toBe(false)
  })

  describe('relative to today (fixed at 15 May 2026)', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-05-15T12:00:00Z'))
    })
    afterEach(() => vi.useRealTimers())

    it('past = the whole period ended before this month', () => {
      expect(isPlanPeriodPast(m(4))).toBe(true)
      expect(isPlanPeriodPast(m(5))).toBe(false)
      expect(isPlanPeriodPast(q(1))).toBe(true)
      expect(isPlanPeriodPast(q(4))).toBe(false)
      expect(isPlanPeriodPast(m(12, 2025))).toBe(true)
    })

    it('current = the period contains this month', () => {
      expect(isPlanPeriodCurrent(q(6))).toBe(true)
      expect(isPlanPeriodCurrent(m(5))).toBe(true)
      expect(isPlanPeriodCurrent(m(6))).toBe(false)
    })
  })
})
