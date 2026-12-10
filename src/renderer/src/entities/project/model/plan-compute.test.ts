import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aggregateMetricValue, computeProjectPlan } from './plan-compute'
import type { PlanTarget } from './plan-types'
import { emp, pay, project } from './test-fixtures'

const Q1 = { granularity: 'quarter' as const, month: 1, year: 2026 }
const JAN = { granularity: 'month' as const, month: 1, year: 2026 }

const target = (
  metric: PlanTarget['metric'],
  targetValue: number,
  operator: PlanTarget['operator']
): PlanTarget => ({
  id: metric,
  projectId: '1',
  metric,
  targetValue,
  operator,
  period: Q1,
  createdAt: '',
  updatedAt: ''
})

const payments = [
  pay({ direction: 'income', type: 'recurring', amount: 1000 }),
  pay({ direction: 'income', amount: 600, date: '2026-02-10' }),
  pay({ type: 'recurring', amount: 400 })
]
const employees = [emp({ salary: 100 })]

describe('plan metric aggregation over a quarter', () => {
  it('revenue is summed across months', () => {
    expect(aggregateMetricValue('revenue', project(), payments, employees, Q1)).toBe(3600)
  })

  it('burn is the monthly average', () => {
    expect(aggregateMetricValue('burn', project(), payments, employees, Q1)).toBe(500)
  })

  it('cash and MRR use the last month of the period', () => {
    expect(aggregateMetricValue('mrr', project(), payments, employees, Q1)).toBe(1000)
    const marchCash = aggregateMetricValue('cash', project(), payments, employees, {
      ...JAN,
      month: 3
    })
    expect(aggregateMetricValue('cash', project(), payments, employees, Q1)).toBe(marchCash)
  })

  it('a single month uses that month KPI directly', () => {
    expect(aggregateMetricValue('revenue', project(), payments, employees, JAN)).toBe(1000)
  })
})

describe('plan status', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-02-15T12:00:00Z')) // Q1 is current, not past
  })
  afterEach(() => vi.useRealTimers())

  const row = (targets: PlanTarget[], metric: string) =>
    computeProjectPlan(project(), payments, employees, Q1, targets).rows.find(
      (r) => r.metric === metric
    )!

  it('returns all five metrics, marking those without a target', () => {
    const plan = computeProjectPlan(project(), payments, employees, Q1, [])
    expect(plan.rows.map((r) => r.metric)).toEqual(['revenue', 'burn', 'cash', 'mrr', 'runway'])
    expect(plan.rows.every((r) => r.status === 'no_target')).toBe(true)
    expect(plan).toMatchObject({ isPast: false, isCurrent: true })
  })

  it('on_track when the forecast meets the target', () => {
    expect(row([target('revenue', 3000, 'gte')], 'revenue')).toMatchObject({
      status: 'on_track',
      variancePct: 20,
      actual: null
    })
    expect(row([target('burn', 600, 'lte')], 'burn').status).toBe('on_track')
  })

  it('at_risk within 10% of the target, off_track beyond', () => {
    expect(row([target('revenue', 3900, 'gte')], 'revenue')).toMatchObject({
      status: 'at_risk',
      variancePct: -8
    })
    expect(row([target('revenue', 5000, 'gte')], 'revenue').status).toBe('off_track')
    expect(row([target('burn', 400, 'lte')], 'burn').status).toBe('off_track')
  })

  it('a zero target never divides by zero', () => {
    expect(row([target('mrr', 0, 'eq')], 'mrr')).toMatchObject({
      variancePct: 0,
      status: 'at_risk'
    })
  })

  it('past periods report the actual value', () => {
    vi.setSystemTime(new Date('2026-07-01T12:00:00Z'))
    expect(row([target('revenue', 1, 'gte')], 'revenue')).toMatchObject({
      actual: 3600,
      forecast: 3600
    })
  })
})
