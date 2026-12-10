import { ragDeleteEmbeddings, ragSaveEmbeddings, ragSearch } from '@qvac/sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRagContext, deleteDocumentChunks, indexDocumentChunks, indexProject } from './rag'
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

  it('turns records into sentences, embeds them and saves them in the project workspace', async () => {
    await indexProject(projectId)

    const { workspace, documents } = vi.mocked(ragSaveEmbeddings).mock.calls[0][0]
    expect(workspace).toBe(`project-${projectId}`)
    const byId = Object.fromEntries(documents.map((d) => [d.id.replace(/-\d+$/, ''), d.content]))
    expect(byId.transaction).toBe(
      '2026-03-01: expense of 12.50 EUR category Food account Bank — pizza'
    )
    expect(byId.goal).toBe('Goal "Trip": saved 250.00 of 1000.00')
    expect(byId.receipt).toBe('Receipt from Luigi, total 12.5, items: Pizza')
    for (const d of documents) {
      expect(d.embedding).toEqual([0.1, 0.2, 0.3])
      expect(d.embeddingModelId).toBe('embeddinggemma-300m-q4')
    }
  })

  it('embeds only new records on later calls (session cache)', async () => {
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

  it('builds prompt context from hits above the score floor', async () => {
    vi.mocked(ragSearch).mockResolvedValue([
      { id: 'a', content: 'pizza 12.50', score: 0.8 },
      { id: 'b', content: 'noise', score: 0.05 }
    ] as never)

    const ctx = await buildRagContext(projectId, 'food spending')

    expect(ragSearch).toHaveBeenCalledWith({
      modelId: 'embed-model',
      query: 'food spending',
      topK: 6,
      workspace: `project-${projectId}`
    })
    expect(ctx).toBe('Most relevant records (semantic search):\n- pizza 12.50')
  })

  it('returns no context for blank questions, empty results or failures', async () => {
    expect(await buildRagContext(projectId, '   ')).toBe('')
    vi.mocked(ragSearch).mockResolvedValue([])
    expect(await buildRagContext(projectId, 'x')).toBe('')
    vi.mocked(ragSearch).mockRejectedValue(new Error('worker died'))
    expect(await buildRagContext(projectId, 'x')).toBe('')
  })

  it('indexes and removes document chunks by stable ids', async () => {
    await indexDocumentChunks(projectId, 7, ['part one', 'part two'])
    expect(vi.mocked(ragSaveEmbeddings).mock.calls[0][0].documents.map((d) => d.id)).toEqual([
      'doc-7-0',
      'doc-7-1'
    ])

    await deleteDocumentChunks(projectId, 7, 2)
    expect(ragDeleteEmbeddings).toHaveBeenCalledWith({
      workspace: `project-${projectId}`,
      ids: ['doc-7-0', 'doc-7-1']
    })
  })
})
