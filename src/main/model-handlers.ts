import { z } from 'zod'
import { handle, noArgs } from './ipc'
import { modelIdSchema } from '../shared/ipc-schemas'
import { listModels, selectModel } from './model'

export const registerModelHandlers = (): void => {
  handle('models:list', noArgs, () => listModels())

  handle('models:select', z.tuple([modelIdSchema]), (event, id) =>
    selectModel(id, (pct) => event.sender.send('models:progress', pct))
  )
}
