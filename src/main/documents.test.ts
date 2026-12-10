import { beforeEach, describe, expect, it, vi } from 'vitest'
import { addDocument, deleteDocument, listDocuments } from './documents'
import { deleteDocumentChunks, indexDocumentChunks } from './rag'
import { createEmptyProject, freshStore } from '../test/helpers'

vi.mock('./rag', () => ({ indexDocumentChunks: vi.fn(), deleteDocumentChunks: vi.fn() }))

const words = (n: number): string =>
  Array.from({ length: n }, (_, i) => `word${String(i).padStart(4, '0')}`).join(' ')

describe('document upload and chunking', () => {
  let projectId: number

  beforeEach(async () => {
    await freshStore()
    projectId = createEmptyProject()
    vi.mocked(indexDocumentChunks).mockReset()
    vi.mocked(deleteDocumentChunks).mockReset()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('stores a short document as one chunk tagged with its filename', async () => {
    const doc = await addDocument('note.pdf', '  Hello   world \n\n\n\n end ', projectId)
    expect(doc).toMatchObject({
      filename: 'note.pdf',
      chunk_count: 1,
      char_count: 'Hello world \n\n end'.length
    })
    expect(indexDocumentChunks).toHaveBeenCalledWith(projectId, doc.id, [
      '[note.pdf] Hello world end'
    ])
  })

  it('splits long text into ≤1000-char chunks that overlap', async () => {
    const text = words(500) // 500 × 9 chars ≈ 4500 chars
    const doc = await addDocument('big.pdf', text, projectId)
    const chunks = vi
      .mocked(indexDocumentChunks)
      .mock.calls[0][2].map((c) => c.replace('[big.pdf] ', ''))

    expect(doc.chunk_count).toBe(chunks.length)
    expect(chunks.length).toBeGreaterThan(4)
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(1000 + 150)
    // Consecutive chunks share text (150-char overlap) so no sentence is lost at a border.
    for (let i = 1; i < chunks.length; i++) {
      const tail = chunks[i - 1].slice(-40)
      expect(chunks[i]).toContain(tail.slice(tail.indexOf(' ') + 1))
    }
    // Every word survives.
    const joined = chunks.join(' ')
    expect(joined).toContain('word0000')
    expect(joined).toContain('word0499')
  })

  it('rejects documents without readable text', async () => {
    await expect(addDocument('blank.pdf', '  \n\t ', projectId)).rejects.toThrow(/No readable text/)
    expect(listDocuments(projectId)).toEqual([])
  })

  it('lists newest first and deletes both the row and its vectors', async () => {
    const a = await addDocument('a.pdf', 'alpha', projectId)
    const b = await addDocument('b.pdf', words(300), projectId)
    expect(listDocuments(projectId).map((d) => d.filename)).toEqual(['b.pdf', 'a.pdf'])

    await deleteDocument(b.id, projectId)
    expect(deleteDocumentChunks).toHaveBeenCalledWith(projectId, b.id, b.chunk_count)
    expect(listDocuments(projectId).map((d) => d.id)).toEqual([a.id])
  })
})
