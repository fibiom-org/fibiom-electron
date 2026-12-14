import * as secureStore from './secure-store'
import { indexDocumentChunks, deleteDocumentChunks } from './rag'
import { extractPdfIsolated, type PdfResult } from './pdf-service'

const CHUNK_SIZE = 1000
const CHUNK_OVERLAP = 150

export interface DocumentRow {
  id: number
  project_id: number
  filename: string
  char_count: number
  chunk_count: number
  created_at: string
}

const resolveProjectId = (projectId?: number): number | null => {
  if (projectId) {
    const exists = secureStore.query('SELECT 1 FROM projects WHERE id = ?', [projectId])[0]
    if (!exists) throw new Error(`Project ${projectId} not found`)
    return projectId
  }
  const row = secureStore.query<{ id: number }>('SELECT id FROM projects ORDER BY id LIMIT 1')[0]
  return row?.id ?? null
}

const chunkText = (text: string): string[] => {
  const words = text.split(/\s+/).filter(Boolean)
  const chunks: string[] = []
  let current = ''

  for (const word of words) {
    if (current.length + word.length + 1 > CHUNK_SIZE && current) {
      chunks.push(current.trim())
      const tail = current.slice(Math.max(0, current.length - CHUNK_OVERLAP))
      current = `${tail} ${word}`
    } else {
      current = current ? `${current} ${word}` : word
    }
  }
  if (current.trim()) chunks.push(current.trim())
  return chunks
}

export const listDocuments = (projectId?: number): DocumentRow[] => {
  const pid = resolveProjectId(projectId)
  if (pid === null) return []
  return secureStore.query<DocumentRow>(
    `SELECT id, project_id, filename, char_count, chunk_count, created_at
     FROM documents
     WHERE project_id = ?
     ORDER BY created_at DESC, id DESC`,
    [pid]
  )
}

export const addDocument = async (
  filename: string,
  text: string,
  projectId?: number
): Promise<DocumentRow> => {
  const pid = resolveProjectId(projectId)
  if (pid === null) throw new Error('Create a project before uploading documents')
  const clean = text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!clean) throw new Error('No readable text found in this document')

  const chunks = chunkText(clean)

  secureStore.exec(
    `INSERT INTO documents (project_id, filename, char_count, chunk_count)
     VALUES (?, ?, ?, ?)`,
    [pid, filename, clean.length, chunks.length]
  )
  const doc = secureStore.query<DocumentRow>(
    `SELECT id, project_id, filename, char_count, chunk_count, created_at
     FROM documents WHERE rowid = last_insert_rowid()`
  )[0]

  console.log(`[documents] embedding ${chunks.length} chunk(s) (doc ${doc.id})`)
  try {
    await indexDocumentChunks(
      pid,
      doc.id,
      chunks.map((chunk) => `[${filename}] ${chunk}`)
    )
  } catch (err) {
    // Don't leave a document row that the chat can never retrieve.
    secureStore.exec('DELETE FROM documents WHERE id = ?', [doc.id])
    throw err
  }

  return doc
}

export const deleteDocument = async (documentId: number, projectId?: number): Promise<void> => {
  const pid = resolveProjectId(projectId)
  if (pid === null) return
  const row = secureStore.query<{ chunk_count: number }>(
    'SELECT chunk_count FROM documents WHERE id = ? AND project_id = ?',
    [documentId, pid]
  )[0]
  if (row) await deleteDocumentChunks(pid, documentId, row.chunk_count)
  secureStore.exec('DELETE FROM documents WHERE id = ? AND project_id = ?', [documentId, pid])
}

const PDF_ERRORS: Record<Exclude<PdfResult, { ok: true }>['code'], string> = {
  TOO_LARGE: 'This PDF is too large (max 25 MB).',
  TOO_MANY_PAGES: 'This PDF has too many pages (max 300).',
  INVALID_PDF: 'This file is not a valid PDF or is damaged.',
  ENCRYPTED_PDF: 'Password-protected PDFs are not supported.',
  PARSE_FAILED: 'The PDF could not be read.',
  TIMEOUT: 'Reading the PDF took too long and was stopped.',
  WORKER_CRASHED: 'The PDF reader stopped unexpectedly.'
}

/** Parse an untrusted PDF out-of-process, then index its text. */
export const addPdfDocument = async (
  filename: string,
  bytes: Uint8Array,
  projectId?: number,
  extract: (bytes: Uint8Array) => Promise<PdfResult> = extractPdfIsolated
): Promise<DocumentRow> => {
  resolveProjectId(projectId) // fail fast before spending time parsing
  const result = await extract(bytes)
  if (!result.ok) {
    console.warn(`[documents] PDF rejected: ${result.code}`)
    throw new Error(PDF_ERRORS[result.code])
  }
  if (!result.text.trim()) throw new Error('No selectable text found — is this a scanned PDF?')
  return addDocument(filename, result.text, projectId)
}
