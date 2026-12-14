/**
 * Entry point of the PDF utility process (Electron `utilityProcess`).
 *
 * It receives raw PDF bytes, returns extracted text, and holds nothing else:
 * no database handle, no master key, no derived key, no access to the app's IPC.
 * A crash, hang or exploit in the PDF parser is contained to this process,
 * which the main process kills on timeout and after every request.
 */
import { extractPdfText, PdfExtractError } from './pdf-extract'

// pdfjs detects Node with `!(process.versions.electron && process.type &&
// process.type !== 'browser')`. In a utility process `process.type` is
// 'utility', so pdfjs would take its browser path (no DOMMatrix/Path2D
// polyfills, Web Worker loading) and fail with "DOMMatrix is not defined".
// This process is plain Node with no DOM, so present it as such. Verified
// against the packaged build; the unit tests exercise the same Node path.
Object.defineProperty(process, 'type', { value: undefined, configurable: true })

process.parentPort.once('message', async (event) => {
  const { bytes } = event.data as { bytes: Uint8Array }
  try {
    const result = await extractPdfText(new Uint8Array(bytes))
    process.parentPort.postMessage({ ok: true, ...result })
  } catch (err) {
    process.parentPort.postMessage({
      ok: false,
      code: err instanceof PdfExtractError ? err.code : 'PARSE_FAILED'
    })
  }
})
