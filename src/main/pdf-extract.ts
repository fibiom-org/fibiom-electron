/**
 * Pure PDF → text extraction. Runs inside the low-privilege PDF utility process
 * (pdf-worker.ts); imported by nothing that touches the database or keys.
 * Deliberately has no imports from the rest of src/main.
 */

export const PDF_LIMITS = {
  maxBytes: 25 * 1024 * 1024,
  maxPages: 300,
  maxChars: 2_000_000
} as const

export type PdfErrorCode =
  | 'TOO_LARGE'
  | 'TOO_MANY_PAGES'
  | 'INVALID_PDF'
  | 'ENCRYPTED_PDF'
  | 'PARSE_FAILED'

export class PdfExtractError extends Error {
  constructor(readonly code: PdfErrorCode) {
    super(code)
  }
}

export interface PdfText {
  text: string
  pages: number
  truncated: boolean
}

export const extractPdfText = async (
  bytes: Uint8Array,
  limits: { maxBytes: number; maxPages: number; maxChars: number } = PDF_LIMITS
): Promise<PdfText> => {
  if (bytes.byteLength === 0 || bytes.byteLength > limits.maxBytes) {
    throw new PdfExtractError('TOO_LARGE')
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = pdfjs.getDocument({
    data: bytes,
    // pdfjs-dist 6 no longer has an eval code path (the `isEvalSupported`
    // option, CVE-2024-4367's mitigation, was removed with it).
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    verbosity: 0
  })
  try {
    let doc
    try {
      doc = await task.promise
    } catch (err) {
      const name = (err as Error)?.name
      if (name === 'PasswordException') throw new PdfExtractError('ENCRYPTED_PDF')
      if (name === 'InvalidPDFException') throw new PdfExtractError('INVALID_PDF')
      throw new PdfExtractError('PARSE_FAILED')
    }
    if (doc.numPages > limits.maxPages) throw new PdfExtractError('TOO_MANY_PAGES')

    const pages: string[] = []
    let total = 0
    let truncated = false
    for (let n = 1; n <= doc.numPages; n++) {
      const content = await (await doc.getPage(n)).getTextContent()
      const text = content.items.map((item) => ('str' in item ? item.str : '')).join(' ')
      pages.push(text)
      total += text.length
      if (total > limits.maxChars) {
        truncated = true
        break
      }
    }
    const text = pages
      .join('\n\n')
      .replace(/[ \t]+/g, ' ')
      .trim()
      .slice(0, limits.maxChars)
    return { text, pages: doc.numPages, truncated }
  } catch (err) {
    if (err instanceof PdfExtractError) throw err
    throw new PdfExtractError('PARSE_FAILED')
  } finally {
    await task.destroy()
  }
}
