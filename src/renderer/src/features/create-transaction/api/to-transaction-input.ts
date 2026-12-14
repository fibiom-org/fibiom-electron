import type { TransactionDraft } from '@renderer/entities/transaction'
import { loadCategories } from '@renderer/features/settings'
import type { TransactionInputDto } from '../../../../../shared/ipc-schemas'

/** Form draft → main-process DTO. Account and category ids are resolved in main. */
export const toTransactionInput = async (draft: TransactionDraft): Promise<TransactionInputDto> => {
  const categories = await loadCategories()
  const category = categories.find((c) => c.value === draft.category) ?? null
  return {
    projectId: Number(draft.project),
    type: draft.type,
    amount: draft.amount,
    date: draft.date,
    description: draft.description || null,
    category
  }
}
