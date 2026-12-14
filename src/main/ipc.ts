import { join } from 'path'
import { pathToFileURL } from 'url'
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'

/**
 * The only way main registers renderer-callable handlers. Every call is:
 *  1. checked to come from the app's own top-level renderer document, and
 *  2. validated against a Zod tuple of its arguments,
 * before the handler runs. Handlers receive parsed (typed, trimmed) values only.
 */

const devServerUrl = (): string | undefined =>
  typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === 'undefined'
    ? undefined
    : MAIN_WINDOW_VITE_DEV_SERVER_URL

/** file:// URL of the packaged renderer entry — exactly what createWindow() loads. */
export const rendererEntryUrl = (): string =>
  pathToFileURL(join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`)).href

export const isTrustedSender = (event: Pick<IpcMainInvokeEvent, 'senderFrame'>): boolean => {
  const frame = event.senderFrame
  // Only the top-level document of our window — never an iframe or a navigated-away page.
  if (!frame || frame.parent !== null) return false
  return isTrustedRendererUrl(frame.url)
}

/** True only for the app's own renderer document (dev server origin or packaged index.html). */
export const isTrustedRendererUrl = (raw: string): boolean => {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  const dev = devServerUrl()
  if (dev) return url.origin === new URL(dev).origin
  url.hash = ''
  url.search = ''
  return url.href === rendererEntryUrl()
}

export class IpcInputError extends Error {}

type Handler<A extends z.ZodTuple> = (event: IpcMainInvokeEvent, ...args: z.output<A>) => unknown

export const handle = <A extends z.ZodTuple>(channel: string, args: A, fn: Handler<A>): void => {
  ipcMain.handle(channel, async (event, ...raw: unknown[]) => {
    if (!isTrustedSender(event)) {
      console.warn(`[ipc] rejected ${channel} from an untrusted sender`)
      throw new Error('Untrusted IPC sender')
    }
    const parsed = args.safeParse(raw)
    if (!parsed.success) {
      // Paths and messages only — never the offending values (may be financial data).
      const where = parsed.error.issues
        .map((i) => `${i.path.join('.') || '(args)'}: ${i.message}`)
        .join('; ')
      throw new IpcInputError(`Invalid input for ${channel}: ${where}`)
    }
    return fn(event, ...(parsed.data as z.output<A>))
  })
}

/** No arguments allowed. */
export const noArgs = z.tuple([])
