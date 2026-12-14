import type { Tool, ToolCall } from '@qvac/sdk'
import * as secureStore from './secure-store'
import { retrieve } from './rag'

export interface FinancialTools {
  tools: Tool[]
  run: (call: ToolCall) => Promise<string>
}

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const int = (value: unknown, fallback: number): number => {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? Math.floor(n) : fallback
}

interface ToolError {
  status: 'error'
  code: string
  message: string
  availableCategories?: string[]
}

const invalidArg = (name: string, allowed: string): ToolError => ({
  status: 'error',
  code: 'INVALID_ARGUMENT',
  message: `"${name}" must be ${allowed}.`
})

/** "Food & Groceries" ≡ "food and groceries" ≡ "Food&Groceries". */
export const normalizeName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, '')

const isIsoDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

const projectCurrency = (projectId: number): string =>
  secureStore.query<{ currency: string }>('SELECT currency FROM projects WHERE id = ?', [
    projectId
  ])[0]?.currency ?? ''

export const createFinancialTools = (projectId: number): FinancialTools => {
  const cur = projectCurrency(projectId)
  const money = (v: number): string => `${v.toFixed(2)} ${cur}`

  const tools: Tool[] = [
    {
      type: 'function',
      name: 'list_transactions',
      description:
        'List individual transactions, newest first. Filter by type, category name, and date range.',
      parameters: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            description: 'Filter by transaction type',
            enum: ['income', 'expense', 'transfer']
          },
          category: {
            type: 'string',
            description: 'Category name (case-insensitive), includes subcategories'
          },
          since: { type: 'string', description: 'Earliest date, ISO YYYY-MM-DD' },
          until: { type: 'string', description: 'Latest date, ISO YYYY-MM-DD' },
          limit: { type: 'integer', description: 'Max rows to return (default 20, max 100)' }
        },
        required: []
      }
    },
    {
      type: 'function',
      name: 'sum_spending',
      description:
        'Sum total expense (or income) over a period, optionally for one category. Returns JSON with one total per currency. Use for "how much did I spend on X" questions.',
      parameters: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            description: 'Which side to total (default expense)',
            enum: ['income', 'expense']
          },
          category: {
            type: 'string',
            description:
              'Category name (case-insensitive); a parent category includes its subcategories'
          },
          since: { type: 'string', description: 'Earliest date (inclusive), YYYY-MM-DD' },
          until: { type: 'string', description: 'Latest date (inclusive), YYYY-MM-DD' }
        },
        required: []
      }
    },
    {
      type: 'function',
      name: 'account_balances',
      description: 'Current balance of every account in the project, plus the total.',
      parameters: { type: 'object', properties: {}, required: [] }
    },
    {
      type: 'function',
      name: 'list_goals',
      description: 'Savings goals with current vs target amounts and deadlines.',
      parameters: { type: 'object', properties: {}, required: [] }
    },
    {
      type: 'function',
      name: 'search_records',
      description:
        'Semantic search over the user financial records (transactions, receipts, goals) using on-device embeddings. Use for fuzzy/natural questions like "anything about coffee" or "subscriptions".',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Natural-language search query' }
        },
        required: ['query']
      }
    }
  ]

  // ── category resolution (shared by list_transactions and sum_spending) ──
  type CategoryLookup =
    | { ok: true; ids: number[]; name: string; subcategories: number }
    | { ok: false; error: ToolError }

  const resolveCategory = (raw: string, type: string | undefined): CategoryLookup => {
    const visible = secureStore.query<{
      id: number
      name: string
      type: string
      parent_id: number | null
    }>(
      `SELECT id, name, type, parent_id FROM categories
       WHERE (project_id IS NULL OR project_id = ?) ${type ? 'AND type = ?' : ''}
       ORDER BY name`,
      type ? [projectId, type] : [projectId]
    )
    const wanted = normalizeName(raw)
    const roots = visible.filter((c) => normalizeName(c.name) === wanted)
    if (roots.length === 0) {
      return {
        ok: false,
        error: {
          status: 'error',
          code: 'CATEGORY_NOT_FOUND',
          message: `No ${type ?? ''} category matches "${raw}".`.replace('  ', ' '),
          availableCategories: [...new Set(visible.map((c) => c.name))].slice(0, 40)
        }
      }
    }
    // A parent category includes all of its descendants; UNION de-duplicates
    // (and so also survives an accidental parent_id cycle).
    const ids = secureStore
      .query<{ id: number }>(
        `WITH RECURSIVE tree(id) AS (
           SELECT id FROM categories WHERE id IN (${roots.map(() => '?').join(',')})
           UNION
           SELECT c.id FROM categories c JOIN tree ON c.parent_id = tree.id
           WHERE c.project_id IS NULL OR c.project_id = ?
         )
         SELECT id FROM tree`,
        [...roots.map((r) => r.id), projectId]
      )
      .map((r) => r.id)
    return { ok: true, ids, name: roots[0].name, subcategories: ids.length - roots.length }
  }

  const dateArgs = (
    args: Record<string, unknown>
  ): { since?: string; until?: string } | ToolError => {
    const since = str(args.since)
    const until = str(args.until)
    for (const [key, value] of [
      ['since', since],
      ['until', until]
    ] as const) {
      if (value !== undefined && !isIsoDate(value)) {
        return {
          status: 'error',
          code: 'INVALID_DATE',
          message: `"${key}" must be a real date in YYYY-MM-DD format.`
        }
      }
    }
    if (since && until && since > until) {
      return { status: 'error', code: 'INVALID_DATE_RANGE', message: '"since" is after "until".' }
    }
    return { since, until }
  }

  const listTransactions = (args: Record<string, unknown>): string => {
    const clauses = ['t.project_id = ?']
    const params: unknown[] = [projectId]
    const type = str(args.type)
    if (type) {
      if (!['income', 'expense', 'transfer'].includes(type)) {
        return JSON.stringify(invalidArg('type', 'income, expense or transfer'))
      }
      clauses.push('t.type = ?')
      params.push(type)
    }
    const category = str(args.category)
    if (category) {
      const found = resolveCategory(category, type === 'transfer' ? undefined : type)
      if (!found.ok) return JSON.stringify(found.error)
      clauses.push(`t.category_id IN (${found.ids.map(() => '?').join(',')})`)
      params.push(...found.ids)
    }
    const dates = dateArgs(args)
    if ('status' in dates) return JSON.stringify(dates)
    if (dates.since) {
      clauses.push('substr(t.date, 1, 10) >= ?')
      params.push(dates.since)
    }
    if (dates.until) {
      clauses.push('substr(t.date, 1, 10) <= ?')
      params.push(dates.until)
    }
    const limit = Math.min(Math.max(int(args.limit, 20), 1), 100)
    params.push(limit)

    const rows = secureStore.query<{
      date: string
      type: string
      amount: number
      currency: string
      description: string | null
      category: string | null
    }>(
      `SELECT t.date, t.type, t.amount, a.currency, t.description, c.name AS category
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN categories c ON c.id = t.category_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY t.date DESC, t.id DESC
       LIMIT ?`,
      params
    )
    if (rows.length === 0) return 'No matching transactions.'
    return rows
      .map((r) => {
        const cat = r.category ? ` (${r.category})` : ''
        const desc = r.description ? ` — ${r.description}` : ''
        return `${r.date} ${r.type} ${r.amount.toFixed(2)} ${r.currency}${cat}${desc}`
      })
      .join('\n')
  }

  /**
   * Totals per currency (amounts in different currencies are never added
   * together — the app has no FX conversion). Returns JSON:
   * { status: 'success', totals: [{ currency, amount, transactionCount }], ... }
   * or { status: 'error', code, message, ... }.
   */
  const sumSpending = (args: Record<string, unknown>): string => {
    const type = str(args.type) ?? 'expense'
    if (type !== 'income' && type !== 'expense') {
      return JSON.stringify(invalidArg('type', 'income or expense'))
    }
    const clauses = ['t.project_id = ?', 't.type = ?']
    const params: unknown[] = [projectId, type]

    const rawCategory = str(args.category)
    let category: { name: string; subcategoriesIncluded: number } | null = null
    if (rawCategory) {
      const found = resolveCategory(rawCategory, type)
      if (!found.ok) return JSON.stringify(found.error)
      clauses.push(`t.category_id IN (${found.ids.map(() => '?').join(',')})`)
      params.push(...found.ids)
      category = { name: found.name, subcategoriesIncluded: found.subcategories }
    }

    const dates = dateArgs(args)
    if ('status' in dates) return JSON.stringify(dates)
    if (dates.since) {
      clauses.push('substr(t.date, 1, 10) >= ?')
      params.push(dates.since)
    }
    if (dates.until) {
      clauses.push('substr(t.date, 1, 10) <= ?')
      params.push(dates.until)
    }

    const rows = secureStore.query<{ currency: string; amount: number; n: number }>(
      `SELECT a.currency AS currency, SUM(t.amount) AS amount, COUNT(*) AS n
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       WHERE ${clauses.join(' AND ')}
       GROUP BY a.currency
       ORDER BY a.currency`,
      params
    )
    return JSON.stringify({
      status: 'success',
      type,
      category,
      period: { since: dates.since ?? null, until: dates.until ?? null },
      totals: rows.map((r) => ({
        currency: r.currency,
        amount: Math.round(r.amount * 100) / 100,
        transactionCount: r.n
      })),
      transactionCount: rows.reduce((sum, r) => sum + r.n, 0)
    })
  }

  const accountBalances = (): string => {
    const rows = secureStore.query<{
      name: string
      type: string
      currency: string
      balance: number
    }>(
      `SELECT a.name, a.type, a.currency,
              a.initial_balance + COALESCE((
                SELECT SUM(CASE t.type WHEN 'income' THEN t.amount
                                       WHEN 'expense' THEN -t.amount
                                       ELSE 0 END)
                FROM transactions t WHERE t.account_id = a.id
              ), 0) AS balance
       FROM accounts a
       WHERE a.project_id = ?
       ORDER BY a.name`,
      [projectId]
    )
    if (rows.length === 0) return 'No accounts.'
    const lines = rows.map((a) => `- ${a.name} [${a.type}]: ${a.balance.toFixed(2)} ${a.currency}`)
    const total = rows.filter((a) => a.currency === cur).reduce((sum, a) => sum + a.balance, 0)
    lines.push(`Total (${cur} accounts): ${money(total)}`)
    return lines.join('\n')
  }

  const listGoals = (): string => {
    const rows = secureStore.query<{
      name: string
      target_amount: number
      current_amount: number
      deadline: string | null
    }>('SELECT name, target_amount, current_amount, deadline FROM goals WHERE project_id = ?', [
      projectId
    ])
    if (rows.length === 0) return 'No goals set.'
    return rows
      .map((g) => {
        const deadline = g.deadline ? `, by ${g.deadline}` : ''
        return `- ${g.name}: ${money(g.current_amount)} / ${money(g.target_amount)}${deadline}`
      })
      .join('\n')
  }

  const searchRecords = async (args: Record<string, unknown>): Promise<string> => {
    const query = str(args.query)
    if (!query) return 'No query provided.'
    const hits = await retrieve(projectId, query)
    return hits.length === 0 ? 'No relevant records found.' : hits.map((h) => `- ${h}`).join('\n')
  }

  const run = async (call: ToolCall): Promise<string> => {
    const args = (call.arguments ?? {}) as Record<string, unknown>
    try {
      switch (call.name) {
        case 'list_transactions':
          return listTransactions(args)
        case 'sum_spending':
          return sumSpending(args)
        case 'account_balances':
          return accountBalances()
        case 'list_goals':
          return listGoals()
        case 'search_records':
          return await searchRecords(args)
        default:
          return `Unknown tool: ${call.name}`
      }
    } catch (err) {
      return `Tool ${call.name} failed: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  return { tools, run }
}
