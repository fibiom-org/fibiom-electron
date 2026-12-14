import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFinancialTools, normalizeName } from './financial-tools'
import * as secureStore from './secure-store'
import { createEmptyProject, freshStore } from '../test/helpers'

vi.mock('./rag', () => ({ retrieve: vi.fn() }))

const sum = async (projectId: number, args: Record<string, unknown> = {}) =>
  JSON.parse(
    await createFinancialTools(projectId).run({
      id: 's',
      name: 'sum_spending',
      arguments: args
    } as never)
  )

/** Real encrypted DB: categories with a hierarchy, two currencies, two projects. */
const seed = () => {
  const p = createEmptyProject('Household', 'PLN')
  const other = createEmptyProject('Side business', 'PLN')
  const q = <T>(sql: string, params: unknown[] = []) => secureStore.query<T>(sql, params)
  const account = (project: number, name: string, currency: string): number =>
    q<{ id: number }>(
      "INSERT INTO accounts (project_id, name, type, currency) VALUES (?, ?, 'bank', ?) RETURNING id",
      [project, name, currency]
    )[0].id
  const category = (name: string, parent: number | null, project: number | null = null): number =>
    q<{ id: number }>(
      "INSERT INTO categories (project_id, name, type, parent_id) VALUES (?, ?, 'expense', ?) RETURNING id",
      [project, name, parent]
    )[0].id
  const tx = (project: number, acc: number, cat: number | null, amount: number, date: string) =>
    secureStore.exec(
      "INSERT INTO transactions (project_id, account_id, category_id, amount, type, date) VALUES (?, ?, ?, ?, 'expense', ?)",
      [project, acc, cat, amount, date]
    )

  const pln = account(p, 'PKO', 'PLN')
  const eur = account(p, 'Revolut', 'EUR')
  const otherPln = account(other, 'mBank', 'PLN')

  const food = category('Food & Groceries', null)
  const restaurants = category('Restaurants', food)
  const cafes = category('Cafes', restaurants) // grandchild
  const transport = category('Transport', null)

  tx(p, pln, food, 100, '2026-03-01')
  tx(p, pln, restaurants, 50, '2026-03-15')
  tx(p, eur, cafes, 20, '2026-03-31')
  tx(p, pln, transport, 999, '2026-03-10')
  tx(p, pln, food, 7, '2026-04-01') // just outside March
  tx(other, otherPln, food, 5000, '2026-03-05') // other project, same global category
  return { p, other, food, restaurants }
}

describe('sum_spending', () => {
  let ids: ReturnType<typeof seed>

  beforeEach(async () => {
    await freshStore()
    secureStore.exec('DELETE FROM projects') // drop demo data; tests own their fixtures
    ids = seed()
  })

  it('unknown category → structured error with the available categories, not a zero total', async () => {
    const out = await sum(ids.p, { category: 'Crypto' })
    expect(out).toMatchObject({ status: 'error', code: 'CATEGORY_NOT_FOUND' })
    expect(out.availableCategories).toEqual(
      expect.arrayContaining(['Food & Groceries', 'Restaurants', 'Transport'])
    )
    expect(out.totals).toBeUndefined()
  })

  it('matches names that differ in case, spacing and "&" vs "and"', async () => {
    for (const name of [
      'food and groceries',
      'FOOD & GROCERIES',
      'Food&Groceries',
      ' food  &  groceries '
    ]) {
      const out = await sum(ids.p, { category: name, since: '2026-03-01', until: '2026-03-31' })
      expect(out.status).toBe('success')
      expect(out.category.name).toBe('Food & Groceries')
    }
    expect(normalizeName('Food & Groceries')).toBe(normalizeName('food and groceries'))
  })

  it('a parent category includes children and grandchildren, each transaction once', async () => {
    const out = await sum(ids.p, {
      category: 'Food & Groceries',
      since: '2026-03-01',
      until: '2026-03-31'
    })
    expect(out.category).toEqual({ name: 'Food & Groceries', subcategoriesIncluded: 2 })
    expect(out.totals).toEqual([
      { currency: 'EUR', amount: 20, transactionCount: 1 },
      { currency: 'PLN', amount: 150, transactionCount: 2 }
    ])
    const child = await sum(ids.p, {
      category: 'Restaurants',
      since: '2026-03-01',
      until: '2026-03-31'
    })
    expect(child.totals).toEqual([
      { currency: 'EUR', amount: 20, transactionCount: 1 },
      { currency: 'PLN', amount: 50, transactionCount: 1 }
    ])
  })

  it('never adds amounts in different currencies', async () => {
    const out = await sum(ids.p, { since: '2026-03-01', until: '2026-03-31' })
    expect(out.totals).toEqual([
      { currency: 'EUR', amount: 20, transactionCount: 1 },
      { currency: 'PLN', amount: 1149, transactionCount: 3 }
    ])
    expect(out).not.toHaveProperty('total')
  })

  it('empty result is a success with no totals', async () => {
    const out = await sum(ids.p, { category: 'Transport', since: '2027-01-01' })
    expect(out).toMatchObject({ status: 'success', totals: [], transactionCount: 0 })
  })

  it('is scoped to its project even when categories are shared', async () => {
    const mine = await sum(ids.p, { category: 'Food & Groceries' })
    const theirs = await sum(ids.other, { category: 'Food & Groceries' })
    expect(mine.totals.find((t: { currency: string }) => t.currency === 'PLN').amount).toBe(157)
    expect(theirs.totals).toEqual([{ currency: 'PLN', amount: 5000, transactionCount: 1 }])
  })

  it('date bounds are inclusive on both ends', async () => {
    const first = await sum(ids.p, {
      category: 'Food & Groceries',
      since: '2026-03-01',
      until: '2026-03-01'
    })
    expect(first.totals).toEqual([{ currency: 'PLN', amount: 100, transactionCount: 1 }])
    const last = await sum(ids.p, {
      category: 'Food & Groceries',
      since: '2026-03-31',
      until: '2026-03-31'
    })
    expect(last.totals).toEqual([{ currency: 'EUR', amount: 20, transactionCount: 1 }])
    const april = await sum(ids.p, { category: 'Food & Groceries', since: '2026-04-01' })
    expect(april.totals).toEqual([{ currency: 'PLN', amount: 7, transactionCount: 1 }])
  })

  it('validates arguments instead of guessing', async () => {
    expect(await sum(ids.p, { since: '2026-02-30' })).toMatchObject({ code: 'INVALID_DATE' })
    expect(await sum(ids.p, { since: 'March' })).toMatchObject({ code: 'INVALID_DATE' })
    expect(await sum(ids.p, { since: '2026-04-01', until: '2026-03-01' })).toMatchObject({
      code: 'INVALID_DATE_RANGE'
    })
    expect(await sum(ids.p, { type: 'transfer' })).toMatchObject({ code: 'INVALID_ARGUMENT' })
  })
})
