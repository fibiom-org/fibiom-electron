import { join } from 'path'
import { utilityProcess } from 'electron'
import type { PdfErrorCode, PdfText } from './pdf-extract'

export const PDF_TIMEOUT_MS = 60_000

export type PdfResult =
  | ({ ok: true } & PdfText)
  | { ok: false; code: PdfErrorCode | 'TIMEOUT' | 'WORKER_CRASHED' }

/**
 * Parse an untrusted PDF in a fresh, short-lived utility process. The process
 * is given the bytes and nothing else, and is always killed afterwards.
 */
export const extractPdfIsolated = (bytes: Uint8Array): Promise<PdfResult> =>
  new Promise((resolve) => {
    const child = utilityProcess.fork(join(__dirname, 'pdf-worker.js'), [], {
      serviceName: 'Fibiom PDF parser',
      stdio: 'ignore',
      // Inherit nothing secret: only what Node needs to start.
      env: { PATH: process.env.PATH ?? '' }
    })
    let settled = false
    const finish = (result: PdfResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill()
      resolve(result)
    }
    const timer = setTimeout(() => finish({ ok: false, code: 'TIMEOUT' }), PDF_TIMEOUT_MS)
    child.once('message', (msg: PdfResult) => finish(msg))
    child.once('exit', () => finish({ ok: false, code: 'WORKER_CRASHED' }))
    child.once('spawn', () => child.postMessage({ bytes }))
  })
