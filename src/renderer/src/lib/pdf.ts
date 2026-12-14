import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const RENDER_SCALE = 2

export const isPdf = (file: File): boolean =>
  file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')

// Invoice rasterisation still needs a canvas, so it stays in this (sandboxed,
// CSP-restricted) renderer; text extraction for documents runs in main's PDF
// utility process. Limits keep a hostile file from exhausting the renderer.
const MAX_PDF_BYTES = 25 * 1024 * 1024
const MAX_RENDER_PIXELS = 4096 * 4096

const loadPdf = (data: Uint8Array) => pdfjs.getDocument({ data, enableXfa: false })

const renderPdfFirstPage = async (file: File): Promise<Blob> => {
  if (file.size > MAX_PDF_BYTES) throw new Error('This PDF is too large (max 25 MB)')
  const data = new Uint8Array(await file.arrayBuffer())
  const loadingTask = loadPdf(data)
  try {
    const pdf = await loadingTask.promise
    const page = await pdf.getPage(1)
    let viewport = page.getViewport({ scale: RENDER_SCALE })
    if (viewport.width * viewport.height > MAX_RENDER_PIXELS) {
      const shrink = Math.sqrt(MAX_RENDER_PIXELS / (viewport.width * viewport.height))
      viewport = page.getViewport({ scale: RENDER_SCALE * shrink })
    }
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not get a canvas context')

    await page.render({ canvas, canvasContext: context, viewport }).promise

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('Could not rasterize the PDF page')
    return blob
  } finally {
    await loadingTask.destroy()
  }
}

export const toImageBlob = async (file: File): Promise<{ blob: Blob; ext: string }> => {
  if (isPdf(file)) {
    return { blob: await renderPdfFirstPage(file), ext: 'png' }
  }
  const ext = file.name.split('.').pop()?.toLowerCase() || 'png'
  return { blob: file, ext }
}
