import { completion } from '@qvac/sdk'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as chat from './chat'
import { registerLlmHandlers } from './llm'
import { buildRagContext } from './rag'
import {
  captureHandlers,
  createEmptyProject,
  fakeCompletion,
  fakeIpcEvent as fakeEvent,
  freshStore
} from '../test/helpers'

vi.mock('./model', () => ({
  ensureModel: vi.fn(async () => 'llm-1'),
  readStatus: vi.fn(),
  unloadSharedModel: vi.fn()
}))
vi.mock('./embeddings', () => ({ unloadEmbeddingModel: vi.fn() }))
vi.mock('./rag', () => ({
  buildRagContext: vi.fn(async () => 'Most relevant records (semantic search):\n- pizza 12.50'),
  retrieve: vi.fn(async () => [])
}))

let handlers: Awaited<ReturnType<typeof captureHandlers>>

describe('llm:infer — on-device agent loop', () => {
  let chatId: number

  beforeAll(async () => {
    handlers = await captureHandlers(registerLlmHandlers)
  })

  beforeEach(async () => {
    await freshStore()
    vi.mocked(completion).mockReset()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const projectId = createEmptyProject('Pizzeria', 'EUR')
    chatId = chat.createChat(projectId).id
    chat.appendMessage(chatId, 'user', 'How much did I spend on food?')
  })

  it('registers the llm IPC channels', () => {
    expect([...handlers.keys()]).toEqual(
      expect.arrayContaining(['llm:status', 'llm:download', 'llm:infer', 'llm:unload'])
    )
  })

  it('grounds the prompt with financial data and RAG, streams tokens, ends with a sentinel', async () => {
    vi.mocked(completion).mockReturnValue(
      fakeCompletion({
        text: 'You spent 12.50 EUR.',
        deltas: ['You spent ', '12.50 EUR.']
      }) as never
    )
    const { event, sent } = fakeEvent()

    const answer = await handlers.get('llm:infer')!(event, chatId)

    expect(answer).toBe('You spent 12.50 EUR.')
    expect(buildRagContext).toHaveBeenCalledWith(
      expect.any(Number),
      'How much did I spend on food?'
    )
    const { history, tools, stream } = vi.mocked(completion).mock.calls[0][0]
    expect(stream).toBe(true)
    expect(tools!.map((t) => t.name)).toContain('sum_spending')
    expect(history[0].role).toBe('system')
    expect(history[0].content).toContain('Project: Pizzeria (business, base currency EUR)')
    expect(history[0].content).toContain('--- RELEVANT RECORDS ---')
    expect(history.at(-1)).toEqual({ role: 'user', content: 'How much did I spend on food?' })
    expect(sent).toEqual([
      ['llm:stream', 'You spent '],
      ['llm:stream', '12.50 EUR.'],
      ['llm:stream', '']
    ])
  })

  it('runs a tool the model asks for, feeds the result back, then answers', async () => {
    vi.mocked(completion)
      .mockReturnValueOnce(
        fakeCompletion({
          toolCalls: [{ name: 'sum_spending', arguments: { category: 'Food' } }] as never
        }) as never
      )
      .mockReturnValueOnce(fakeCompletion({ text: 'Nothing spent on food yet.' }) as never)
    const { event, sent } = fakeEvent()

    const answer = await handlers.get('llm:infer')!(event, chatId)

    expect(answer).toBe('Nothing spent on food yet.')
    expect(completion).toHaveBeenCalledTimes(2)
    const secondHistory = vi.mocked(completion).mock.calls[1][0].history
    expect(secondHistory.at(-1)).toEqual({
      role: 'tool',
      content: 'sum_spending → Total expense on Food: 0.00 EUR across 0 transactions.'
    })
    expect(sent).toContainEqual([
      'llm:tool',
      { name: 'sum_spending', arguments: { category: 'Food' } }
    ])
  })

  it('stops after 5 steps even if the model keeps calling tools', async () => {
    vi.mocked(completion).mockImplementation(
      () =>
        fakeCompletion({
          text: 'still thinking',
          toolCalls: [{ name: 'list_goals', arguments: {} }] as never
        }) as never
    )
    const answer = await handlers.get('llm:infer')!(fakeEvent().event, chatId)
    expect(completion).toHaveBeenCalledTimes(5)
    expect(answer).toBe('still thinking')
  })

  it('strips <think> reasoning from the final answer', async () => {
    vi.mocked(completion).mockReturnValue(
      fakeCompletion({ text: '<think>let me compute</think>\nBurn is 3k/month.' }) as never
    )
    expect(await handlers.get('llm:infer')!(fakeEvent().event, chatId)).toBe('Burn is 3k/month.')
  })

  it('fails clearly for an unknown chat', async () => {
    await expect(handlers.get('llm:infer')!(fakeEvent().event, 999)).rejects.toThrow(
      'Chat 999 not found'
    )
  })
})
