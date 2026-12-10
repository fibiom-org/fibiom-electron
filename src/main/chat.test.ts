import { completion } from '@qvac/sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as chat from './chat'
import { createEmptyProject, fakeCompletion, freshStore } from '../test/helpers'

vi.mock('./model', () => ({ ensureModel: vi.fn(async () => 'model-1') }))

describe('chat repository', () => {
  let projectId: number

  beforeEach(async () => {
    await freshStore()
    projectId = createEmptyProject()
    vi.mocked(completion).mockReset()
  })

  it('creates chats with a pending title unless one is given', () => {
    expect(chat.createChat(projectId)).toMatchObject({ title: null, title_status: 'pending' })
    expect(chat.createChat(projectId, 'Budget')).toMatchObject({
      title: 'Budget',
      title_status: 'ready'
    })
    expect(chat.listChats(projectId)).toHaveLength(2)
  })

  it('appends messages in order and returns them with the chat', () => {
    const c = chat.createChat(projectId)
    chat.appendMessage(c.id, 'user', 'hello')
    chat.appendMessage(c.id, 'assistant', 'hi!')

    const loaded = chat.getChat(c.id)!
    expect(loaded.messages.map((m) => [m.role, m.content])).toEqual([
      ['user', 'hello'],
      ['assistant', 'hi!']
    ])
  })

  it('rejects messages for a missing chat and returns null for unknown ids', () => {
    expect(() => chat.appendMessage(999, 'user', 'x')).toThrow('Chat 999 not found')
    expect(chat.getChat(999)).toBeNull()
  })

  it('deleting a chat removes its messages', () => {
    const c = chat.createChat(projectId)
    chat.appendMessage(c.id, 'user', 'x')
    chat.deleteChat(c.id)
    expect(chat.getChat(c.id)).toBeNull()
    expect(chat.listChats(projectId)).toEqual([])
  })

  it('generates a cleaned, capitalised title with the on-device model', async () => {
    vi.mocked(completion).mockReturnValue(
      fakeCompletion({ text: '<think>hmm</think> "monthly coffee spending."' }) as never
    )
    const c = chat.createChat(projectId)
    chat.appendMessage(c.id, 'user', 'How much did I spend on coffee?')

    const titled = await chat.generateChatTitle(c.id)
    expect(titled).toMatchObject({ title: 'Monthly Coffee Spending', title_status: 'ready' })
  })

  it('falls back to keywords from the conversation when the model fails', async () => {
    vi.mocked(completion).mockImplementation(() => {
      throw new Error('model crashed')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const c = chat.createChat(projectId)
    chat.appendMessage(c.id, 'user', 'What is my runway for the startup?')

    const titled = await chat.generateChatTitle(c.id)
    expect(titled.title).toBe('Runway Startup')
  })

  it('names an empty conversation "New chat" without calling the model', async () => {
    const c = chat.createChat(projectId)
    expect((await chat.generateChatTitle(c.id)).title).toBe('New chat')
    expect(completion).not.toHaveBeenCalled()
  })
})
