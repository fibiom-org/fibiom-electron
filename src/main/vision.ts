import { app } from 'electron'
import { randomUUID } from 'crypto'
import { mkdir, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { completion } from '@qvac/sdk'
import { z } from 'zod'
import { handle, noArgs } from './ipc'
import {
  MAX_IMAGE_BYTES,
  bytesSchema,
  imageExtSchema,
  visionPromptSchema
} from '../shared/ipc-schemas'
import { ensureModel, readStatus, unloadSharedModel } from './model'

const DEFAULT_PROMPT = `Extract the data from this receipt/invoice and return STRICTLY valid JSON
with no explanation and no markdown, matching this schema:
{
  "merchant": string | null,
  "date": string | null,        // ISO 8601 if recognizable
  "currency": string | null,
  "total": number | null,
  "items": [{ "name": string, "qty": number | null, "price": number | null }]
}
If a field is not recognizable, use null. Numbers must not include a currency symbol.`

/**
 * The QVAC worker reads attachments from a path, so the image must touch disk
 * for the duration of one inference. It goes to an app-private directory
 * (0700), under a random name with an allow-listed extension (no path
 * traversal via the renderer-supplied extension), readable only by the user
 * (0600), and is removed afterwards.
 */
const scratchDir = async (): Promise<string> => {
  const dir = join(app.getPath('userData'), 'tmp')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  return dir
}

export function registerVisionHandlers(): void {
  handle('vision:status', noArgs, () => readStatus())

  handle('vision:download', noArgs, async (event) => {
    await ensureModel((pct) => event.sender.send('vision:progress', pct))
    return readStatus()
  })

  handle(
    'vision:parse',
    z.tuple([bytesSchema(MAX_IMAGE_BYTES), imageExtSchema, visionPromptSchema]),
    async (event, bytes, ext, prompt) => {
      const id = await ensureModel((pct) => event.sender.send('vision:progress', pct))

      const tmpPath = join(await scratchDir(), `${randomUUID()}.${ext}`)
      await writeFile(tmpPath, Buffer.from(bytes), { mode: 0o600, flag: 'wx' })

      try {
        const run = completion({
          modelId: id,
          history: [
            {
              role: 'user',
              content: prompt?.trim() || DEFAULT_PROMPT,
              attachments: [{ path: tmpPath }]
            }
          ],
          stream: true
        })

        for await (const token of run.tokenStream) {
          event.sender.send('vision:stream', token)
        }
        event.sender.send('vision:stream', '')

        const final = await run.final
        if (final.stopReason === 'length') {
          console.warn(
            '[vision] receipt parse truncated (stopReason: length); JSON may be incomplete'
          )
        }
        return {
          text: final.contentText,
          stats: final.stats,
          stopReason: final.stopReason
        }
      } finally {
        await unlink(tmpPath).catch((err: NodeJS.ErrnoException) => {
          console.error(`[vision] could not remove the temporary image (${err.code ?? 'error'})`)
        })
      }
    }
  )

  handle('vision:unload', noArgs, () => unloadSharedModel())
}
