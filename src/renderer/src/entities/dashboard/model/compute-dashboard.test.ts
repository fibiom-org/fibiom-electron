import { describe, expect, it } from 'vitest'
import { computeDashboardData } from './compute-dashboard'
import { emp, pay, project } from '@renderer/entities/project/model/test-fixtures'

const JUNE = { month: 6, year: 2026 }

describe('portfolio dashboard', () => {
  it('returns an all-zero dashboard when no project matches the mode', () => {
    const data = computeDashboardData(JUNE, 'personal', [project({ type: 'business' })], [], [])
    expect(data.summary).toEqual({ operatingFunds: 0, investing: 0, debt: 0, netWorth: 0 })
    expect(data.expensesOverTime.map((p) => p.period)).toEqual([
      '1/2026',
      '2/2026',
      '3/2026',
      '4/2026',
      '5/2026',
      '6/2026'
    ])
    expect(data.periodComparison).toMatchObject({ previousLabel: '5/2026', changePercent: 0 })
    expect(data.runway).toBeNull()
  })

  it('aggregates only projects of the selected mode', () => {
    const projects = [
      project({ id: 'b', initialCash: 1000 }),
      project({ id: 'p', type: 'personal', initialCash: 99999 })
    ]
    const payments = [
      pay({
        projectId: 'b',
        type: 'recurring',
        amount: 100,
        category: 'Rent',
        createdAt: '2026-06-01T00:00:00Z'
      }),
      pay({ projectId: 'p', type: 'recurring', amount: 5000, category: 'Rent' })
    ]
    const data = computeDashboardData(JUNE, 'business', projects, payments, [])

    expect(data.summary.operatingFunds).toBe(900)
    expect(data.expensesByCategory).toEqual([{ name: 'Rent', value: 100 }])
    expect(data.topCategories).toEqual([{ name: 'Rent', amount: 100, sharePercent: 100 }])
    expect(data.runway).toEqual({ monthsRemaining: 9, monthlyBurn: 100, cashOnHand: 900 })
  })

  it('compares with the previous month as a percentage', () => {
    const payments = [
      pay({ projectId: '1', amount: 200, date: '2026-05-10' }),
      pay({ projectId: '1', amount: 300, date: '2026-06-10' })
    ]
    const data = computeDashboardData(JUNE, 'business', [project()], payments, [])
    expect(data.periodComparison).toMatchObject({
      currentTotal: 300,
      previousTotal: 200,
      changePercent: 50
    })
  })

  it('flags categories at least 35% above their 3-month average, graded by severity', () => {
    const monthly = (category: string, amounts: number[]) =>
      amounts.map((amount, i) =>
        pay({ projectId: '1', category, amount, date: `2026-0${3 + i}-15` })
      )
    const payments = [
      ...monthly('Ads', [100, 100, 100, 200]), // +100% → high
      ...monthly('Cloud', [100, 100, 100, 140]), // +40% → low
      ...monthly('Rent', [100, 100, 100, 110]) // +10% → normal
    ]
    const data = computeDashboardData(JUNE, 'business', [project()], payments, [])
    expect(data.anomalies).toEqual([
      {
        id: 'Ads-2026-6',
        description: 'Ads 100% above recent average',
        amount: 100,
        severity: 'high'
      },
      {
        id: 'Cloud-2026-6',
        description: 'Cloud 40% above recent average',
        amount: 40,
        severity: 'low'
      }
    ])
  })

  it('personal mode never shows a runway', () => {
    const data = computeDashboardData(
      JUNE,
      'personal',
      [project({ type: 'personal' })],
      [],
      [emp({ projectId: '1' })]
    )
    expect(data.runway).toBeNull()
  })
})
