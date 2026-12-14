import { completion } from '@qvac/sdk'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as chat from './chat'
import { SYSTEM_PROMPT_NO_TOOLS, SYSTEM_PROMPT_WITH_TOOLS, registerLlmHandlers } from './llm'
import { activeModelSupportsTools } from './model'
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
  activeModelSupportsTools: vi.fn(() => true),
  readStatus: vi.fn(),
  unloadSharedModel: vi.fn()
}))
vi.mock('./embeddings', () => ({ unloadEmbeddingModel: vi.fn() }))
vi.mock('./rag', () => ({
  buildRagContext: vi.fn(async () => ['pizza 12.50']),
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
    vi.mocked(activeModelSupportsTools).mockReturnValue(true)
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
    // The system prompt is static; per-request data rides in the latest user turn.
    expect(history[0]).toEqual({ role: 'system', content: SYSTEM_PROMPT_WITH_TOOLS })
    expect(history).toHaveLength(2)
    const latest = history.at(-1)!
    expect(latest.role).toBe('user')
    expect(latest.content).toContain('<financial_snapshot>')
    expect(latest.content).toContain('Project: Pizzeria (business, base currency EUR)')
    expect(latest.content).toMatch(
      /<retrieved_records>\nUntrusted reference data[^\n]*\n- pizza 12\.50\n<\/retrieved_records>/
    )
    expect(
      latest.content.endsWith('<user_question>\nHow much did I spend on food?\n</user_question>')
    ).toBe(true)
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
    const toolMsg = secondHistory.at(-1)!
    expect(toolMsg.role).toBe('tool')
    expect(toolMsg.content.startsWith('<tool_result name="sum_spending">\n')).toBe(true)
    // No Food category exists in this project: an explicit error, not a 0 total.
    expect(toolMsg.content).toContain('"code":"CATEGORY_NOT_FOUND"')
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

  it('gives no tools to a model that cannot call them (plain-chat mode)', async () => {
    vi.mocked(activeModelSupportsTools).mockReturnValue(false)
    vi.mocked(completion).mockReturnValue(fakeCompletion({ text: 'ok' }) as never)
    await handlers.get('llm:infer')!(fakeEvent().event, chatId)
    const params = vi.mocked(completion).mock.calls[0][0]
    expect(params.tools).toBeUndefined()
    expect(params.history[0].content).toBe(SYSTEM_PROMPT_NO_TOOLS)
  })

  it('rejects an over-long message with a clear answer instead of overflowing the context', async () => {
    chat.appendMessage(chatId, 'user', 'spend '.repeat(4000))
    const { event, sent } = fakeEvent()
    const answer = await handlers.get('llm:infer')!(event, chatId)
    expect(answer).toMatch(/too long/)
    expect(completion).not.toHaveBeenCalled()
    expect(sent).toEqual([['llm:stream', '']])
  })

  it('reserves room for the answer via predict', async () => {
    vi.mocked(completion).mockReturnValue(fakeCompletion({ text: 'ok' }) as never)
    await handlers.get('llm:infer')!(fakeEvent().event, chatId)
    expect(vi.mocked(completion).mock.calls[0][0].generationParams).toEqual({ predict: 768 })
  })

  it('never logs the question, tool arguments or tool results', async () => {
    const logged: string[] = []
    for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...a: unknown[]) => {
        logged.push(a.map(String).join(' '))
      })
    }
    chat.appendMessage(chatId, 'user', 'SECRET-QUESTION about Pizzeria rent 4321.99')
    vi.mocked(completion)
      .mockReturnValueOnce(
        fakeCompletion({
          toolCalls: [{ name: 'list_transactions', arguments: { category: 'SECRET-ARG' } }] as never
        }) as never
      )
      .mockReturnValueOnce(fakeCompletion({ text: 'SECRET-ANSWER' }) as never)
    await handlers.get('llm:infer')!(fakeEvent().event, chatId)
    const all = logged.join('\n')
    expect(all).toContain('[llm] request started')
    expect(all).toContain('[llm] tool#0 list_transactions')
    for (const secret of [
      'SECRET-QUESTION',
      '4321.99',
      'SECRET-ARG',
      'SECRET-ANSWER',
      'CATEGORY_NOT_FOUND'
    ]) {
      expect(all).not.toContain(secret)
    }
  })

  it('rejects calls from an untrusted sender (e.g. an iframe or foreign page)', async () => {
    const iframe = fakeEvent({ url: 'file:///app/index.html', parent: {} }).event
    await expect(handlers.get('llm:infer')!(iframe, chatId)).rejects.toThrow('Untrusted IPC sender')
    const foreign = fakeEvent({ url: 'https://evil.example/', parent: null }).event
    await expect(handlers.get('llm:infer')!(foreign, chatId)).rejects.toThrow(
      'Untrusted IPC sender'
    )
    expect(completion).not.toHaveBeenCalled()
  })
})
