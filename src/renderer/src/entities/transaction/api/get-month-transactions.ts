import { DEFAULT_CATEGORY_OPTIONS } from '../model/categories'
import type { TransactionListItem, TransactionType } from '../model/types'

export interface TransactionRow {
  id: number
  projectId: number
  amount: number
  type: TransactionType | 'transfer'
  date: string
  description: string | null
  categoryName: string | null
}

export function mapTransactionRow(row: TransactionRow): TransactionListItem {
  return {
    id: row.id,
    projectId: String(row.projectId),
    amount: row.amount,
    type: row.type as TransactionType,
    date: row.date,
    description: row.description,
    category: DEFAULT_CATEGORY_OPTIONS.find((option) => option.label === row.categoryName) ?? null
  }
}

function monthStart(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}-01`
}

export async function getMonthTransactions(
  month: number,
  year: number
): Promise<TransactionListItem[]> {
  const from = monthStart(year, month)
  const to = month === 12 ? monthStart(year + 1, 1) : monthStart(year, month + 1)
  const rows = await window.transactionsAPI.list({ from, to })
  return rows.map(mapTransactionRow)
}
