import { describe, expect, it } from 'vitest'
import { formatBytes, formatCurrency, formatDate, formatPercent } from './format'

describe('formatters', () => {
  it('currency puts the minus sign in front and keeps the currency', () => {
    expect(formatCurrency(-1234.5, 'USD')).toBe(`-${formatCurrency(1234.5, 'USD')}`)
    expect(formatCurrency(10, 'EUR')).toMatch(/€|EUR/)
    expect(formatCurrency(0)).not.toContain('-')
  })

  it('percent shows an explicit plus for growth', () => {
    expect(formatPercent(12)).toBe('+12%')
    expect(formatPercent(-3)).toBe('-3%')
    expect(formatPercent(0)).toBe('0%')
  })

  it('bytes switch from MB to GB at 1 GiB', () => {
    expect(formatBytes(0)).toBe('—')
    expect(formatBytes(500 * 1024 ** 2)).toBe('500 MB')
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1.5 GB')
  })

  it('dates ignore the time part and pass through garbage', () => {
    expect(formatDate('2026-03-07T23:59:00Z')).toBe(formatDate('2026-03-07'))
    expect(formatDate('not a date')).toBe('not a date')
  })
})
