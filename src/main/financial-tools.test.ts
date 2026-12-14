import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFinancialTools } from './financial-tools'
import { retrieve } from './rag'
import * as secureStore from './secure-store'
import { createEmptyProject, freshStore } from '../test/helpers'

vi.mock('./rag', () => ({ retrieve: vi.fn() }))

const call = (name: string, args: Record<string, unknown> = {}) => ({
  id: name,
  name,
  arguments: args
})

describe('financial tools (LLM function calling)', () => {
  let projectId: number
  let run: ReturnType<typeof createFinancialTools>['run']

  beforeEach(async () => {
    await freshStore()
    projectId = createEmptyProject('Shop', 'EUR')
    const ins = (sql: string, params: unknown[]) => secureStore.exec(sql, params)
    ins(
      "INSERT INTO accounts (project_id, name, type, currency, initial_balance) VALUES (?, 'Bank', 'bank', 'EUR', 1000)",
      [projectId]
    )
    ins(
      "INSERT INTO accounts (project_id, name, type, currency, initial_balance) VALUES (?, 'Wallet', 'crypto', 'USDT', 50)",
      [projectId]
    )
    ins("INSERT INTO categories (project_id, name, type) VALUES (?, 'Coffee', 'expense')", [
      projectId
    ])
    ins("INSERT INTO categories (project_id, name, type) VALUES (?, 'Salary', 'income')", [
      projectId
    ])
    const acc = secureStore.query<{ id: number }>(
      'SELECT id FROM accounts WHERE project_id = ? ORDER BY id',
      [projectId]
    )[0].id
    const cat = (n: string) =>
      secureStore.query<{ id: number }>(
        'SELECT id FROM categories WHERE name = ? AND project_id = ?',
        [n, projectId]
      )[0].id
    const tx = (
      type: string,
      amount: number,
      date: string,
      category: string | null,
      desc: string
    ) =>
      ins(
        'INSERT INTO transactions (project_id, account_id, category_id, amount, type, date, description) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [projectId, acc, category ? cat(category) : null, amount, type, date, desc]
      )
    tx('expense', 4.5, '2026-01-10', 'Coffee', 'latte')
    tx('expense', 3, '2026-02-01', 'Coffee', 'espresso')
    tx('income', 2000, '2026-02-01', 'Salary', 'payroll')
    tx('expense', 100, '2026-02-15', null, 'misc')
    run = createFinancialTools(projectId).run
  })

  it('exposes five JSON-schema tools to the model', () => {
    const { tools } = createFinancialTools(projectId)
    expect(tools.map((t) => t.name)).toEqual([
      'list_transactions',
      'sum_spending',
      'account_balances',
      'list_goals',
      'search_records'
    ])
    for (const t of tools) expect(t.parameters.type).toBe('object')
  })

  it('list_transactions returns newest first with category and description', async () => {
    const out = await run(call('list_transactions'))
    const lines = out.split('\n')
    expect(lines).toHaveLength(4)
    expect(lines[0]).toBe('2026-02-15 expense 100.00 EUR — misc')
    expect(lines.at(-1)).toBe('2026-01-10 expense 4.50 EUR (Coffee) — latte')
  })

  it('list_transactions filters by type, category (case-insensitive) and date range', async () => {
    expect(await run(call('list_transactions', { category: 'coffee', since: '2026-02-01' }))).toBe(
      '2026-02-01 expense 3.00 EUR (Coffee) — espresso'
    )
    expect(await run(call('list_transactions', { type: 'income' }))).toContain('2000.00 EUR')
    expect(await run(call('list_transactions', { until: '2025-12-31' }))).toBe(
      'No matching transactions.'
    )
  })

  it('list_transactions clamps the limit to 1..100 and tolerates junk', async () => {
    expect((await run(call('list_transactions', { limit: 0 }))).split('\n')).toHaveLength(1)
    expect((await run(call('list_transactions', { limit: '2' }))).split('\n')).toHaveLength(2)
    expect((await run(call('list_transactions', { limit: 'lots' }))).split('\n')).toHaveLength(4)
  })

  it('sum_spending totals expenses by default and income on request (structured JSON)', async () => {
    expect(JSON.parse(await run(call('sum_spending')))).toEqual({
      status: 'success',
      type: 'expense',
      category: null,
      period: { since: null, until: null },
      totals: [{ currency: 'EUR', amount: 107.5, transactionCount: 3 }],
      transactionCount: 3
    })
    expect(
      JSON.parse(
        await run(
          call('sum_spending', { category: 'Coffee', since: '2026-01-01', until: '2026-01-31' })
        )
      )
    ).toMatchObject({
      category: { name: 'Coffee', subcategoriesIncluded: 0 },
      totals: [{ currency: 'EUR', amount: 4.5, transactionCount: 1 }]
    })
    expect(JSON.parse(await run(call('sum_spending', { type: 'income' }))).totals).toEqual([
      { currency: 'EUR', amount: 2000, transactionCount: 1 }
    ])
  })

  it('account_balances applies transactions and totals only base-currency accounts', async () => {
    const out = await run(call('account_balances'))
    expect(out).toContain('- Bank [bank]: 2892.50 EUR')
    expect(out).toContain('- Wallet [crypto]: 50.00 USDT')
    expect(out).toContain('Total (EUR accounts): 2892.50 EUR')
  })

  it('list_goals reports progress or the absence of goals', async () => {
    expect(await run(call('list_goals'))).toBe('No goals set.')
    secureStore.exec(
      "INSERT INTO goals (project_id, name, target_amount, current_amount, deadline) VALUES (?, 'Laptop', 2000, 500, '2026-12-31')",
      [projectId]
    )
    expect(await run(call('list_goals'))).toBe('- Laptop: 500.00 EUR / 2000.00 EUR, by 2026-12-31')
  })

  it('search_records delegates to semantic retrieval', async () => {
    vi.mocked(retrieve).mockResolvedValue(['latte at cafe', 'espresso'])
    expect(await run(call('search_records', { query: ' coffee ' }))).toBe(
      '- latte at cafe\n- espresso'
    )
    expect(retrieve).toHaveBeenCalledWith(projectId, 'coffee')
    expect(await run(call('search_records', {}))).toBe('No query provided.')
    vi.mocked(retrieve).mockResolvedValue([])
    expect(await run(call('search_records', { query: 'x' }))).toBe('No relevant records found.')
  })

  it('never throws: unknown tools and failures come back as text for the model', async () => {
    expect(await run(call('drop_tables'))).toBe('Unknown tool: drop_tables')
    vi.mocked(retrieve).mockRejectedValue(new Error('index offline'))
    expect(await run(call('search_records', { query: 'x' }))).toBe(
      'Tool search_records failed: index offline'
    )
  })

  it('keeps SQL parameterised (no injection through arguments)', async () => {
    const out = JSON.parse(await run(call('list_transactions', { category: "x' OR '1'='1" })))
    expect(out).toMatchObject({ status: 'error', code: 'CATEGORY_NOT_FOUND' })
    const sum = JSON.parse(
      await run(call('sum_spending', { since: "2026-01-01' OR '1'='1", category: 'Coffee' }))
    )
    expect(sum).toMatchObject({ status: 'error', code: 'INVALID_DATE' })
  })

  it('scopes every query to its own project', async () => {
    const other = createEmptyProject('Other', 'EUR')
    expect(await createFinancialTools(other).run(call('list_transactions'))).toBe(
      'No matching transactions.'
    )
  })
})
