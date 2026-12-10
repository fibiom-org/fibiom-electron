import { describe, expect, it } from 'vitest'
import { toCsv } from './to-csv'

describe('CSV export', () => {
  it('writes a header and one CRLF-separated row per transaction', () => {
    const csv = toCsv([
      {
        id: 1,
        projectId: '1',
        amount: 12.5,
        type: 'expense',
        category: { label: 'Food' } as never,
        date: '2026-01-02',
        description: 'lunch'
      },
      {
        id: 2,
        projectId: '1',
        amount: 100,
        type: 'income',
        category: null,
        date: '2026-01-03',
        description: null
      }
    ])
    expect(csv.split('\r\n')).toEqual([
      'Date,Type,Category,Description,Amount',
      '2026-01-02,expense,Food,lunch,12.5',
      '2026-01-03,income,,,100'
    ])
  })

  it('quotes cells with commas, quotes or newlines (RFC 4180)', () => {
    const csv = toCsv([
      {
        id: 1,
        projectId: '1',
        amount: 1,
        type: 'expense',
        category: null,
        date: '2026-01-01',
        description: 'a, "b"\nc'
      }
    ])
    expect(csv.split('\r\n')[1]).toBe('2026-01-01,expense,,"a, ""b""\nc",1')
  })

  it('exports only the header for an empty list', () => {
    expect(toCsv([])).toBe('Date,Type,Category,Description,Amount')
  })
})
