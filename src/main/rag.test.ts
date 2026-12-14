import {
  ragCloseWorkspace,
  ragDeleteEmbeddings,
  ragDeleteWorkspace,
  ragListWorkspaces,
  ragSaveEmbeddings,
  ragSearch
} from '@qvac/sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildRagContext,
  deleteDocumentChunks,
  indexDocumentChunks,
  indexProject,
  purgeAllWorkspaces
} from './rag'
import { embedTexts } from './embeddings'
import * as secureStore from './secure-store'
import { createEmptyProject, freshStore } from '../test/helpers'

vi.mock('./embeddings', () => ({
  embedTexts: vi.fn(async (texts: string[]) => texts.map(() => [0.1, 0.2, 0.3])),
  ensureEmbeddingModel: vi.fn(async () => 'embed-model')
}))

describe('RAG over the QVAC vector store', () => {
  let projectId: number

  beforeEach(async () => {
    await freshStore()
    projectId = createEmptyProject('Cafe', 'EUR')
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    secureStore.exec(
      "INSERT INTO accounts (project_id, name, type, currency) VALUES (?, 'Bank', 'bank', 'EUR')",
      [projectId]
    )
    secureStore.exec(
      "INSERT INTO categories (project_id, name, type) VALUES (?, 'Food', 'expense')",
      [projectId]
    )
    secureStore.exec(
      `INSERT INTO transactions (project_id, account_id, category_id, amount, type, date, description)
       VALUES (?, (SELECT id FROM accounts WHERE project_id = ?), (SELECT id FROM categories WHERE project_id = ?), 12.5, 'expense', '2026-03-01', 'pizza')`,
      [projectId, projectId, projectId]
    )
    secureStore.exec(
      "INSERT INTO goals (project_id, name, target_amount, current_amount) VALUES (?, 'Trip', 1000, 250)",
      [projectId]
    )
    secureStore.exec(
      `INSERT INTO receipts (transaction_id, file_path, parsed_data)
       VALUES ((SELECT id FROM transactions WHERE project_id = ?), '/r.jpg', ?)`,
      [projectId, JSON.stringify({ merchant: 'Luigi', total: 12.5, items: [{ name: 'Pizza' }] })]
    )
  })

  it('embeds records; the unencrypted vector store gets vectors + opaque refs, the text stays in the encrypted DB', async () => {
    await indexProject(projectId)

    expect(vi.mocked(embedTexts).mock.calls[0][0]).toEqual([
      '2026-03-01: expense of 12.50 EUR category Food account Bank — pizza',
      'Goal "Trip": saved 250.00 of 1000.00',
      'Receipt from Luigi, total 12.5, items: Pizza'
    ])
    const { workspace, documents } = vi.mocked(ragSaveEmbeddings).mock.calls[0][0]
    expect(workspace).toBe(`project-${projectId}`)
    expect(documents.map((d) => d.id.replace(/-\d+$/, ''))).toEqual([
      'transaction',
      'goal',
      'receipt'
    ])
    for (const d of documents) {
      expect(d.content).toMatch(/^ref:[0-9a-f-]{36}$/)
      expect(JSON.stringify(d)).not.toMatch(/pizza|Luigi|Trip|12\.50/i)
      expect(d.embedding).toEqual([0.1, 0.2, 0.3])
      expect(d.embeddingModelId).toBe('embeddinggemma-300m-q4')
    }
    const stored = secureStore.query<{ content: string }>(
      'SELECT content FROM rag_texts WHERE project_id = ? ORDER BY doc_id',
      [projectId]
    )
    expect(stored.map((r) => r.content)).toContain('Goal "Trip": saved 250.00 of 1000.00')
    // Legacy plaintext under the same ids is purged before the first opaque save.
    expect(ragDeleteEmbeddings).toHaveBeenCalledWith({
      workspace: `project-${projectId}`,
      ids: documents.map((d) => d.id)
    })
  })

  it('re-embeds a record whose text changed', async () => {
    await indexProject(projectId)
    vi.mocked(embedTexts).mockClear()
    secureStore.exec("UPDATE goals SET current_amount = 300 WHERE name = 'Trip'")
    await indexProject(projectId)
    expect(vi.mocked(embedTexts).mock.calls[0][0]).toEqual(['Goal "Trip": saved 300.00 of 1000.00'])
  })

  it('embeds only new records on later calls (persisted in the encrypted DB)', async () => {
    await indexProject(projectId)
    vi.mocked(embedTexts).mockClear()

    secureStore.exec(
      "INSERT INTO goals (project_id, name, target_amount) VALUES (?, 'Car', 9000)",
      [projectId]
    )
    await indexProject(projectId)
    await indexProject(projectId)

    expect(embedTexts).toHaveBeenCalledTimes(1)
    expect(vi.mocked(embedTexts).mock.calls[0][0]).toEqual(['Goal "Car": saved 0.00 of 9000.00'])
  })

  it('joins hits back to their encrypted text, re-ranks with the lexical score and applies the floor', async () => {
    await indexProject(projectId)
    const txId = secureStore.query<{ id: number }>('SELECT id FROM transactions')[0].id
    vi.mocked(ragSearch).mockResolvedValue([
      // opaque entry: vector score only from the store, text score added here
      { id: `transaction-${txId}`, content: 'ref:x', score: 0.15 },
      // legacy entry indexed before the change: plaintext, score already hybrid
      { id: 'doc-9-0', content: 'legacy contract text', score: 0.5 },
      { id: 'goal-999', content: 'ref:unknown', score: 0.9 }, // no text: dropped
      { id: 'doc-8-0', content: 'noise', score: 0.05 }
    ] as never)

    const hits = await buildRagContext(projectId, 'pizza')

    expect(ragSearch).toHaveBeenCalledWith({
      modelId: 'embed-model',
      query: 'pizza',
      topK: 18,
      workspace: `project-${projectId}`
    })
    expect(hits).toEqual([
      'legacy contract text',
      '2026-03-01: expense of 12.50 EUR category Food account Bank — pizza'
    ])
  })

  it('returns no context for blank questions, empty results or failures', async () => {
    expect(await buildRagContext(projectId, '   ')).toEqual([])
    vi.mocked(ragSearch).mockResolvedValue([])
    expect(await buildRagContext(projectId, 'x')).toEqual([])
    vi.mocked(ragSearch).mockRejectedValue(new Error('worker died'))
    expect(await buildRagContext(projectId, 'x')).toEqual([])
  })

  it('reset purges every project workspace from the vector store', async () => {
    vi.mocked(ragListWorkspaces).mockResolvedValue([
      { name: 'project-1', open: true },
      { name: 'project-2', open: false },
      { name: 'something-else', open: false }
    ])
    await expect(purgeAllWorkspaces()).resolves.toEqual({ deleted: 2, failed: 0 })
    expect(ragCloseWorkspace).toHaveBeenCalledWith({ workspace: 'project-1', deleteOnClose: true })
    expect(ragDeleteWorkspace).toHaveBeenCalledWith({ workspace: 'project-2' })
    expect(ragDeleteWorkspace).not.toHaveBeenCalledWith({ workspace: 'something-else' })
  })

  it('indexes and removes document chunks by stable ids', async () => {
    await indexDocumentChunks(projectId, 7, ['part one', 'part two'])
    expect(vi.mocked(ragSaveEmbeddings).mock.calls[0][0].documents.map((d) => d.id)).toEqual([
      'doc-7-0',
      'doc-7-1'
    ])

    expect(
      secureStore.query('SELECT doc_id FROM rag_texts WHERE doc_id LIKE ?', ['doc-7-%'])
    ).toHaveLength(2)

    await deleteDocumentChunks(projectId, 7, 2)
    expect(ragDeleteEmbeddings).toHaveBeenLastCalledWith({
      workspace: `project-${projectId}`,
      ids: ['doc-7-0', 'doc-7-1']
    })
    expect(
      secureStore.query('SELECT doc_id FROM rag_texts WHERE doc_id LIKE ?', ['doc-7-%'])
    ).toEqual([])
  })

  it('logs counts only — never the query or record text', async () => {
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a) => void logs.push(a.join(' ')))
    vi.mocked(ragSearch).mockResolvedValue([])
    await buildRagContext(projectId, 'SECRET-QUERY about pizza')
    const all = logs.join('\n')
    expect(all).toMatch(/\[rag\] retrieved 0\/0 chunk/)
    expect(all).not.toMatch(/SECRET-QUERY|pizza|Luigi/)
  })
})
