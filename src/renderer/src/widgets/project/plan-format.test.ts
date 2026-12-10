import { describe, expect, it } from 'vitest'
import { formatCurrency } from '@renderer/shared/lib/format'
import { formatPlanMetricValue } from './plan-format'

describe('plan metric formatting', () => {
  it('shows runway in months, money in the project currency, dash for missing', () => {
    expect(formatPlanMetricValue('runway', 7.5, 'EUR')).toBe('7.5 mo')
    expect(formatPlanMetricValue('cash', 1000, 'USD')).toBe(formatCurrency(1000, 'USD'))
    expect(formatPlanMetricValue('burn', null, 'EUR')).toBe('—')
  })
})
