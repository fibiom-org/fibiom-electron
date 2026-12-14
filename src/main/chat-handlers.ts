import { z } from 'zod'
import { handle } from './ipc'
import {
  chatContentSchema,
  chatRoleSchema,
  chatTitleSchema,
  idSchema,
  titleStatusSchema
} from '../shared/ipc-schemas'
import * as chat from './chat'

export const registerChatHandlers = (): void => {
  handle('chat:list', z.tuple([idSchema.optional()]), (_e, projectId) => chat.listChats(projectId))

  handle('chat:get', z.tuple([idSchema]), (_e, chatId) => chat.getChat(chatId))

  handle(
    'chat:create',
    z.tuple([idSchema.optional(), chatTitleSchema.nullish()]),
    (_e, projectId, title) => chat.createChat(projectId, title)
  )

  handle(
    'chat:appendMessage',
    z.tuple([idSchema, chatRoleSchema, chatContentSchema]),
    (_e, chatId, role, content) => chat.appendMessage(chatId, role, content)
  )

  handle('chat:delete', z.tuple([idSchema]), (_e, chatId) => {
    chat.deleteChat(chatId)
  })

  handle(
    'chat:updateTitle',
    z.tuple([idSchema, chatTitleSchema, titleStatusSchema.optional()]),
    (_e, chatId, title, titleStatus) => chat.updateChatTitle(chatId, title, titleStatus)
  )

  handle('chat:generateTitle', z.tuple([idSchema]), (_e, chatId) => chat.generateChatTitle(chatId))
}
