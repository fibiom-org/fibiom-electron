import { z } from 'zod'
import { handle } from './ipc'
import {
  idSchema,
  transactionInputSchema,
  transactionListFilterSchema
} from '../shared/ipc-schemas'
import { createTransaction, listTransactions, updateTransaction } from './transactions'

export const registerTransactionHandlers = (): void => {
  handle('transactions:list', z.tuple([transactionListFilterSchema]), (_e, filter) =>
    listTransactions(filter)
  )
  handle('transactions:create', z.tuple([transactionInputSchema]), (_e, input) =>
    createTransaction(input)
  )
  handle('transactions:update', z.tuple([idSchema, transactionInputSchema]), (_e, id, input) =>
    updateTransaction(id, input)
  )
}
