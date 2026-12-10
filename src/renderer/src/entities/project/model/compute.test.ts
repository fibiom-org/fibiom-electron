import { describe, expect, it } from 'vitest'
import {
  computeBurn,
  computeCash,
  computeExpenseSlices,
  computeKpi,
  computeMonthlyTotals,
  computeMrr,
  computeRevenue,
  computeRunway,
  getPaymentsInPeriod,
  paymentAppliesInPeriod,
  summarizeEmployeeChanges,
  summarizePaymentChanges
} from './compute'
import { emp, pay, project } from './test-fixtures'

const MARCH = { month: 3, year: 2026 }

describe('payments in a period', () => {
  it('recurring payments apply every month, one-time only in their month', () => {
    expect(paymentAppliesInPeriod(pay({ type: 'recurring' }), MARCH)).toBe(true)
    expect(paymentAppliesInPeriod(pay({ date: '2026-03-31' }), MARCH)).toBe(true)
    expect(paymentAppliesInPeriod(pay({ date: '2026-04-01' }), MARCH)).toBe(false)
    expect(paymentAppliesInPeriod(pay({ date: null }), MARCH)).toBe(false)
  })

  it('ignores soft-deleted payments and filters by direction', () => {
    const list = [
      pay({ type: 'recurring' }),
      pay({ type: 'recurring', deletedAt: '2026-02-01' }),
      pay({ type: 'recurring', direction: 'income' })
    ]
    expect(getPaymentsInPeriod(list, MARCH)).toHaveLength(2)
    expect(getPaymentsInPeriod(list, MARCH, 'income')).toHaveLength(1)
  })
})

describe('KPIs', () => {
  const payments = [
    pay({ type: 'recurring', amount: 300, category: 'SaaS' }),
    pay({ amount: 200, date: '2026-03-10', category: 'Marketing' }),
    pay({ amount: 999, date: '2026-02-10', category: 'Marketing' }),
    pay({ type: 'recurring', amount: 50, category: 'Payroll' }), // payroll comes from employees
    pay({ direction: 'income', type: 'recurring', amount: 1000 }),
    pay({ direction: 'income', amount: 400, date: '2026-03-02' })
  ]
  const employees = [emp({ salary: 2000 }), emp({ salary: 500, deletedAt: '2026-01-15' })]

  it('burn = vendor expenses in period (excluding Payroll category) + active salaries', () => {
    expect(computeBurn(payments, employees, MARCH)).toBe(300 + 200 + 2000)
  })

  it('revenue counts all income, MRR only recurring income', () => {
    expect(computeRevenue(payments, MARCH)).toBe(1400)
    expect(computeMrr(payments, MARCH)).toBe(1000)
  })

  it('runway is cash / burn rounded to 0.1, null without burn', () => {
    expect(computeRunway(10000, 3000)).toBe(3.3)
    expect(computeRunway(10000, 0)).toBeNull()
    expect(computeRunway(10000, -5)).toBeNull()
  })

  it('cash accumulates recurring flows per active month and dated flows up to the period', () => {
    const p = project({ initialCash: 10000 })
    const flows = [
      pay({ type: 'recurring', amount: 100 }), // Jan..Mar → -300
      pay({ direction: 'income', amount: 500, date: '2026-02-01' }), // +500
      pay({ amount: 999, date: '2026-04-01' }) // after March → ignored
    ]
    const staff = [emp({ salary: 1000, createdAt: '2026-03-01T00:00:00Z' })] // 1 month → -1000
    expect(computeCash(p, flows, staff, MARCH)).toBe(10000 - 300 + 500 - 1000)
  })

  it('cash before anything started equals the initial cash', () => {
    const p = project({ initialCash: 42 })
    expect(computeCash(p, [pay({ type: 'recurring' })], [emp()], { month: 12, year: 2025 })).toBe(
      42
    )
  })

  it('computeKpi bundles every metric', () => {
    const kpi = computeKpi(project(), payments, employees, MARCH)
    expect(kpi).toMatchObject({ burn: 2500, revenue: 1400, mrr: 1000 })
    expect(kpi.runwayMonths).toBe(Math.round((kpi.cash / 2500) * 10) / 10)
  })
})

describe('charts', () => {
  it('expense slices group by category, add payroll, sort descending', () => {
    const slices = computeExpenseSlices(
      [
        pay({ type: 'recurring', amount: 100, category: 'SaaS' }),
        pay({ type: 'recurring', amount: 50, category: 'SaaS' }),
        pay({ type: 'recurring', amount: 400, category: 'Rent' })
      ],
      [emp({ salary: 300 })],
      MARCH
    )
    expect(slices).toEqual([
      { name: 'Rent', value: 400 },
      { name: 'Payroll', value: 300 },
      { name: 'SaaS', value: 150 }
    ])
  })

  it('monthly totals cover N months back and roll over year boundaries', () => {
    const totals = computeMonthlyTotals(
      [pay({ type: 'recurring', amount: 10 })],
      [],
      { month: 2, year: 2026 },
      4
    )
    expect(totals.map((t) => t.period)).toEqual(['11/2025', '12/2025', '1/2026', '2/2026'])
    expect(totals.every((t) => t.expenses === 10 && t.income === 0)).toBe(true)
  })
})

describe('change summaries for the audit history', () => {
  it('lists changed payment fields with old → new values', () => {
    const before = pay({ vendor: 'AWS', amount: 10, note: null })
    expect(summarizePaymentChanges(before, { ...before, amount: 12, note: 'eu-west' })).toBe(
      'amount: 10 → 12, note: — → eu-west'
    )
    expect(summarizePaymentChanges(before, { ...before })).toBeNull()
  })

  it('compares employee names after trimming', () => {
    const before = emp({ name: 'Ann', salary: 1 })
    expect(summarizeEmployeeChanges(before, { name: ' Ann ', salary: 1 })).toBeNull()
    expect(summarizeEmployeeChanges(before, { name: 'Bob', salary: 2 })).toBe(
      'name: Ann → Bob, salary: 1 → 2'
    )
  })
})
