import { z } from 'zod'
import { handle } from './ipc'
import { MAX_PDF_BYTES, bytesSchema, filenameSchema, idSchema } from '../shared/ipc-schemas'
import { addPdfDocument, deleteDocument, listDocuments } from './documents'

export const registerDocumentHandlers = (): void => {
  handle('documents:list', z.tuple([idSchema.optional()]), (_e, projectId) =>
    listDocuments(projectId)
  )

  // The renderer hands over raw bytes; parsing happens in an isolated utility process.
  handle(
    'documents:addPdf',
    z.tuple([filenameSchema, bytesSchema(MAX_PDF_BYTES), idSchema.optional()]),
    (_e, filename, bytes, projectId) => addPdfDocument(filename, bytes, projectId)
  )

  handle(
    'documents:delete',
    z.tuple([idSchema, idSchema.optional()]),
    (_e, documentId, projectId) => deleteDocument(documentId, projectId)
  )
}
