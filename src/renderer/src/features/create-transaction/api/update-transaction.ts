import { type TransactionDraft } from '@renderer/entities/transaction'
import { toTransactionInput } from './to-transaction-input'

export const updateTransaction = async (id: number, draft: TransactionDraft): Promise<void> => {
  await window.transactionsAPI.update(id, await toTransactionInput(draft))
}
