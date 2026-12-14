import type { z } from 'zod'
import * as secureStore from './secure-store'
import type { transactionInputSchema, transactionListFilterSchema } from '../shared/ipc-schemas'

/**
 * Transaction domain operations. All SQL lives here; the renderer reaches these
 * only through the validated `transactions:*` IPC channels.
 */

export type TransactionInput = z.output<typeof transactionInputSchema>
export type TransactionListFilter = z.output<typeof transactionListFilterSchema>

export interface TransactionListRow {
  id: number
  projectId: number
  amount: number
  type: 'income' | 'expense' | 'transfer'
  date: string
  description: string | null
  categoryName: string | null
}

export class NotFoundError extends Error {}

const requireProject = (projectId: number): void => {
  const row = secureStore.query('SELECT 1 FROM projects WHERE id = ?', [projectId])[0]
  if (!row) throw new NotFoundError(`Project ${projectId} not found`)
}

/** The project's default (first) account. Always belongs to `projectId`. */
const projectAccountId = (projectId: number): number => {
  const row = secureStore.query<{ id: number }>(
    'SELECT id FROM accounts WHERE project_id = ? ORDER BY id LIMIT 1',
    [projectId]
  )[0]
  if (!row) throw new NotFoundError('No account found for this project')
  return row.id
}

/**
 * Category id for a UI category: a global category or one of this project's,
 * matched by name and type. Created as a global category if missing (the
 * previous renderer-side behaviour, now done here).
 */
const resolveCategoryId = (
  projectId: number,
  category: TransactionInput['category'],
  type: 'income' | 'expense'
): number | null => {
  if (!category) return null
  const existing = secureStore.query<{ id: number }>(
    `SELECT id FROM categories
     WHERE name = ? AND type = ? AND (project_id IS NULL OR project_id = ?)
     ORDER BY project_id IS NULL, id LIMIT 1`,
    [category.label, type, projectId]
  )[0]
  if (existing) return existing.id
  const inserted = secureStore.query<{ id: number }>(
    'INSERT INTO categories (project_id, name, color, icon, type) VALUES (NULL, ?, ?, ?, ?) RETURNING id',
    [category.label, category.color, category.icon, type]
  )[0]
  return inserted.id
}

export const listTransactions = (filter: TransactionListFilter = {}): TransactionListRow[] => {
  const clauses: string[] = []
  const params: unknown[] = []
  if (filter?.from) {
    clauses.push('t.date >= ?')
    params.push(filter.from)
  }
  if (filter?.to) {
    clauses.push('t.date < ?')
    params.push(filter.to)
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  return secureStore.query<TransactionListRow>(
    `SELECT t.id, t.project_id AS projectId, t.amount, t.type, t.date, t.description,
            c.name AS categoryName
     FROM transactions t
     LEFT JOIN categories c ON c.id = t.category_id
     ${where}
     ORDER BY t.date DESC, t.created_at DESC, t.id DESC`,
    params
  )
}

export const createTransaction = (input: TransactionInput): { id: number } =>
  secureStore.transaction(() => {
    requireProject(input.projectId)
    const accountId = projectAccountId(input.projectId)
    const categoryId = resolveCategoryId(input.projectId, input.category, input.type)
    const row = secureStore.query<{ id: number }>(
      `INSERT INTO transactions (project_id, account_id, category_id, amount, type, description, date)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [
        input.projectId,
        accountId,
        categoryId,
        input.amount,
        input.type,
        input.description || null,
        input.date
      ]
    )[0]
    return { id: row.id }
  })

export const updateTransaction = (id: number, input: TransactionInput): void =>
  secureStore.transaction(() => {
    const existing = secureStore.query<{ type: string }>(
      'SELECT type FROM transactions WHERE id = ?',
      [id]
    )[0]
    if (!existing) throw new NotFoundError(`Transaction ${id} not found`)
    // Transfers are not editable through this form (it only knows income/expense).
    if (existing.type === 'transfer') throw new Error('Transfers cannot be edited here')
    requireProject(input.projectId)
    // Account and category are re-resolved for the target project, so a
    // transaction can never end up pointing at another project's account.
    const accountId = projectAccountId(input.projectId)
    const categoryId = resolveCategoryId(input.projectId, input.category, input.type)
    secureStore.exec(
      `UPDATE transactions
       SET project_id = ?, account_id = ?, amount = ?, type = ?, category_id = ?, description = ?, date = ?
       WHERE id = ?`,
      [
        input.projectId,
        accountId,
        input.amount,
        input.type,
        categoryId,
        input.description || null,
        input.date,
        id
      ]
    )
  })
