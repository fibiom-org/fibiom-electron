import { type TransactionDraft } from '@renderer/entities/transaction'
import { toTransactionInput } from './to-transaction-input'

export async function saveTransaction(draft: TransactionDraft): Promise<void> {
  await window.transactionsAPI.create(await toTransactionInput(draft))
}
