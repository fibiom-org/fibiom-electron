import type { TransactionListItem } from '../model/types'
import { mapTransactionRow } from './get-month-transactions'

export async function getAllTransactions(): Promise<TransactionListItem[]> {
  const rows = await window.transactionsAPI.list()
  return rows.map(mapTransactionRow)
}
