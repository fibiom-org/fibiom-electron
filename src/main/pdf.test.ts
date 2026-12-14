import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { utilityProcess } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { extractPdfText, PDF_LIMITS } from './pdf-extract'
import { extractPdfIsolated, PDF_TIMEOUT_MS } from './pdf-service'
import { addPdfDocument } from './documents'
import { indexDocumentChunks } from './rag'
import { createEmptyProject, freshStore } from '../test/helpers'
import { makePdf } from '../test/pdf-fixture'

vi.mock('./rag', () => ({ indexDocumentChunks: vi.fn(), deleteDocumentChunks: vi.fn() }))

describe('PDF text extraction (real pdfjs, untrusted input)', () => {
  it('extracts text from every page', async () => {
    const out = await extractPdfText(makePdf(['Invoice 42 total 99.50', 'Page two']))
    expect(out).toEqual({ text: 'Invoice 42 total 99.50\n\nPage two', pages: 2, truncated: false })
  })

  it('classifies damaged files instead of crashing', async () => {
    await expect(
      extractPdfText(new TextEncoder().encode('not a pdf at all'))
    ).rejects.toMatchObject({
      code: 'INVALID_PDF'
    })
    const pdf = makePdf(['x'])
    await expect(extractPdfText(pdf.slice(0, 40))).rejects.toMatchObject({
      code: expect.stringMatching(/INVALID_PDF|PARSE_FAILED/)
    })
  })

  it('enforces size, page and text limits', async () => {
    await expect(extractPdfText(new Uint8Array())).rejects.toMatchObject({ code: 'TOO_LARGE' })
    await expect(
      extractPdfText(makePdf(['a']), { ...PDF_LIMITS, maxBytes: 10 })
    ).rejects.toMatchObject({ code: 'TOO_LARGE' })
    await expect(
      extractPdfText(makePdf(['a', 'b', 'c']), { ...PDF_LIMITS, maxPages: 2 })
    ).rejects.toMatchObject({ code: 'TOO_MANY_PAGES' })
    const capped = await extractPdfText(makePdf(['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc']), {
      ...PDF_LIMITS,
      maxChars: 15
    })
    expect(capped.truncated).toBe(true)
    expect(capped.text.length).toBeLessThanOrEqual(15)
  })
})

describe('PDF parser process isolation', () => {
  const importsOf = (file: string): string[] =>
    [...readFileSync(join(__dirname, file), 'utf8').matchAll(/(?:from|import\()\s*'([^']+)'/g)].map(
      (m) => m[1]
    )

  it('the worker and the parser import nothing that can reach the database, keys or app IPC', () => {
    expect(importsOf('pdf-worker.ts')).toEqual(['./pdf-extract'])
    expect(importsOf('pdf-extract.ts')).toEqual(['pdfjs-dist/legacy/build/pdf.mjs'])
  })

  describe('extractPdfIsolated', () => {
    class FakeChild extends EventEmitter {
      posted: unknown[] = []
      killed = false
      postMessage(m: unknown): void {
        this.posted.push(m)
      }
      kill(): boolean {
        this.killed = true
        return true
      }
    }
    let child: FakeChild

    beforeEach(() => {
      child = new FakeChild()
      vi.mocked(utilityProcess.fork).mockReturnValue(child as never)
    })
    afterEach(() => vi.useRealTimers())

    it('sends only the bytes, inherits no environment secrets and kills the process afterwards', async () => {
      process.env.MASTER_KEY = 'should-not-leak'
      const bytes = makePdf(['x'])
      const pending = extractPdfIsolated(bytes)
      child.emit('spawn')
      child.emit('message', { ok: true, text: 'x', pages: 1, truncated: false })
      await expect(pending).resolves.toMatchObject({ ok: true, text: 'x' })

      const [modulePath, args, options] = vi.mocked(utilityProcess.fork).mock.calls[0]
      expect(modulePath).toMatch(/pdf-worker\.js$/)
      expect(args).toEqual([])
      expect(Object.keys(options!.env!)).toEqual(['PATH'])
      expect(child.posted).toEqual([{ bytes }])
      expect(child.killed).toBe(true)
      delete process.env.MASTER_KEY
    })

    it('times out a hung parser and kills it', async () => {
      vi.useFakeTimers()
      const pending = extractPdfIsolated(makePdf(['x']))
      vi.advanceTimersByTime(PDF_TIMEOUT_MS + 1)
      await expect(pending).resolves.toEqual({ ok: false, code: 'TIMEOUT' })
      expect(child.killed).toBe(true)
    })

    it('reports a crashed parser', async () => {
      const pending = extractPdfIsolated(makePdf(['x']))
      child.emit('exit', 1)
      await expect(pending).resolves.toEqual({ ok: false, code: 'WORKER_CRASHED' })
    })
  })
})

describe('addPdfDocument', () => {
  let projectId: number
  beforeEach(async () => {
    await freshStore()
    projectId = createEmptyProject()
    vi.mocked(indexDocumentChunks).mockReset()
  })

  it('indexes text from the isolated parser; logs neither file name nor content', async () => {
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a) => void logs.push(a.join(' ')))
    const doc = await addPdfDocument('salary-SECRET.pdf', makePdf(['x']), projectId, async () => ({
      ok: true,
      text: 'Employment contract SECRET',
      pages: 1,
      truncated: false
    }))
    expect(doc.filename).toBe('salary-SECRET.pdf')
    expect(indexDocumentChunks).toHaveBeenCalledOnce()
    expect(logs.join('\n')).not.toContain('SECRET')
  })

  it('maps parser failures to user-facing messages and stores nothing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(
      addPdfDocument('a.pdf', makePdf(['x']), projectId, async () => ({
        ok: false,
        code: 'TIMEOUT'
      }))
    ).rejects.toThrow(/took too long/)
    await expect(
      addPdfDocument('a.pdf', makePdf(['x']), projectId, async () => ({
        ok: true,
        text: '   ',
        pages: 1,
        truncated: false
      }))
    ).rejects.toThrow(/scanned PDF/)
    expect(indexDocumentChunks).not.toHaveBeenCalled()
  })

  it('removes the document row if indexing fails', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.mocked(indexDocumentChunks).mockRejectedValueOnce(new Error('embedder offline'))
    await expect(
      addPdfDocument('a.pdf', makePdf(['x']), projectId, async () => ({
        ok: true,
        text: 'hello',
        pages: 1,
        truncated: false
      }))
    ).rejects.toThrow('embedder offline')
    const { listDocuments } = await import('./documents')
    expect(listDocuments(projectId)).toEqual([])
  })
})
