import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { completion } from '@qvac/sdk'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { devDbBaseDir } from './db-path'
import { registerVisionHandlers } from './vision'
import { captureHandlers, fakeIpcEvent } from '../test/helpers'

vi.mock('./model', () => ({
  ensureModel: vi.fn(async (onProgress: (p: number) => void) => {
    onProgress(100)
    return 'vlm-1'
  }),
  readStatus: vi.fn(async () => ({ ready: true, loaded: true })),
  unloadSharedModel: vi.fn()
}))

let handlers: Awaited<ReturnType<typeof captureHandlers>>
const scratch = (): string => join(devDbBaseDir(), 'tmp')
const scratchFiles = (): string[] => (existsSync(scratch()) ? readdirSync(scratch()) : [])

describe('vision:parse — receipt parsing with the on-device VLM', () => {
  beforeAll(async () => {
    handlers = await captureHandlers(registerVisionHandlers)
  })

  it('sends the image as an attachment, streams tokens and cleans up the temp file', async () => {
    let attachmentPath = ''
    vi.mocked(completion).mockImplementation(((opts: {
      history: { content: string; attachments: { path: string }[] }[]
    }) => {
      attachmentPath = opts.history[0].attachments[0].path
      expect(scratchFiles()).toHaveLength(1)
      // Only the user can read the temporary image.
      expect(statSync(attachmentPath).mode & 0o077).toBe(0)
      return {
        tokenStream: (async function* () {
          yield '{"vendor":'
          yield '"Luigi"}'
        })(),
        final: Promise.resolve({ contentText: '{"vendor":"Luigi"}', stopReason: 'stop', stats: {} })
      }
    }) as never)
    const { event, sent } = fakeIpcEvent()

    const result = await handlers.get('vision:parse')!(
      event,
      new Uint8Array([1, 2, 3]),
      'jpg',
      'Read it'
    )

    expect(result).toMatchObject({ text: '{"vendor":"Luigi"}', stopReason: 'stop' })
    expect(attachmentPath).toMatch(/[/\\]tmp[/\\][0-9a-f-]{36}\.jpg$/)
    expect(vi.mocked(completion).mock.calls[0][0].history[0].content).toBe('Read it')
    expect(sent).toEqual([
      ['vision:progress', 100],
      ['vision:stream', '{"vendor":'],
      ['vision:stream', '"Luigi"}'],
      ['vision:stream', '']
    ])
    expect(scratchFiles()).toEqual([])
  })

  it('removes the temp image even when inference fails', async () => {
    vi.mocked(completion).mockImplementation(() => {
      throw new Error('out of memory')
    })
    await expect(
      handlers.get('vision:parse')!(fakeIpcEvent().event, new Uint8Array([1]), 'png')
    ).rejects.toThrow('out of memory')
    expect(scratchFiles()).toEqual([])
  })

  it('rejects path traversal and non-image extensions, empty and oversized images', async () => {
    const parse = handlers.get('vision:parse')!
    vi.mocked(completion).mockClear()
    for (const ext of ['../../../../tmp/evil', 'png/../../x', 'exe', 'html', '']) {
      await expect(parse(fakeIpcEvent().event, new Uint8Array([1]), ext)).rejects.toThrow(
        /Invalid input/
      )
    }
    await expect(parse(fakeIpcEvent().event, new Uint8Array(), 'png')).rejects.toThrow(
      /Invalid input/
    )
    await expect(
      parse(fakeIpcEvent().event, new Uint8Array(21 * 1024 * 1024), 'png')
    ).rejects.toThrow(/Invalid input/)
    expect(completion).not.toHaveBeenCalled()
  })
})
