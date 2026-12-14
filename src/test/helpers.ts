import type { ToolCall } from '@qvac/sdk'
import * as secureStore from '../main/secure-store'
import { rendererEntryUrl } from '../main/ipc'

export const MASTER_KEY = 'correct horse battery staple'

/** Wipe the per-file temp store and create a fresh, unlocked, migrated one. */
export const freshStore = async (): Promise<void> => {
  secureStore.reset()
  await secureStore.setup(MASTER_KEY)
}

/** Insert an empty project (no demo rows) and return its id. */
export const createEmptyProject = (name = 'Test Co', currency = 'EUR'): number => {
  const userId = secureStore.query<{ id: number }>('SELECT id FROM users LIMIT 1')[0].id
  secureStore.exec(
    "INSERT INTO projects (user_id, name, type, currency) VALUES (?, ?, 'business', ?)",
    [userId, name, currency]
  )
  return secureStore.query<{ id: number }>('SELECT last_insert_rowid() AS id')[0].id
}

export interface FakeRun {
  text?: string
  toolCalls?: ToolCall[]
  stopReason?: string
  deltas?: string[]
}

/** Shape of `completion()` from @qvac/sdk: a token stream plus a final result. */
export const fakeCompletion = (run: FakeRun) => ({
  events: (async function* () {
    for (const text of run.deltas ?? (run.text ? [run.text] : [])) {
      yield { type: 'contentDelta', text }
    }
  })(),
  final: Promise.resolve({
    contentText: run.text ?? '',
    toolCalls: run.toolCalls ?? [],
    stopReason: run.stopReason ?? 'stop'
  })
})

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>

/** Collect ipcMain.handle registrations so tests can invoke IPC channels directly. */
export const captureHandlers = async (register: () => void): Promise<Map<string, Handler>> => {
  const { ipcMain } = await import('electron')
  const { vi } = await import('vitest')
  const handlers = new Map<string, Handler>()
  vi.mocked(ipcMain.handle).mockImplementation(((channel: string, fn: Handler) => {
    handlers.set(channel, fn)
  }) as never)
  register()
  return handlers
}

/**
 * A fake IPC event that records everything sent back to the renderer. By
 * default it comes from the app's own top-level renderer document; pass a
 * different frame to simulate an untrusted sender.
 */
export const fakeIpcEvent = (
  senderFrame: { url: string; parent: unknown } | null = {
    url: rendererEntryUrl(),
    parent: null
  }
) => {
  const sent: [string, unknown][] = []
  return {
    sent,
    event: {
      senderFrame,
      sender: { send: (channel: string, payload: unknown) => sent.push([channel, payload]) }
    }
  }
}
