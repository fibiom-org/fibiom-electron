import { BrowserWindow, dialog } from 'electron'
import { z } from 'zod'
import * as secureStore from './secure-store'
import { handle, noArgs } from './ipc'
import { masterKeySchema } from '../shared/ipc-schemas'
import { purgeAllWorkspaces } from './rag'

export function registerAuthHandlers(): void {
  handle('auth:status', noArgs, () => secureStore.status())
  handle('auth:setup', z.tuple([masterKeySchema]), (_e, masterKey) => secureStore.setup(masterKey))
  handle('auth:unlock', z.tuple([masterKeySchema]), (_e, masterKey) =>
    secureStore.unlock(masterKey)
  )
  handle('auth:lock', noArgs, () => secureStore.lock())
  handle('auth:reset', noArgs, async (event) => {
    // Irreversible: confirmed in a native dialog owned by main, so a
    // compromised renderer cannot wipe the user's data on its own.
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      type: 'warning' as const,
      buttons: ['Cancel', 'Delete all data'],
      defaultId: 0,
      cancelId: 0,
      title: 'Delete all data?',
      message: 'Delete the encrypted database and every local AI index?',
      detail: 'This cannot be undone. Without a backup the data is gone for good.'
    }
    const { response } = win
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options)
    if (response !== 1) return { reset: false }
    secureStore.reset()
    // The vector store lives outside the encrypted DB; remove it too.
    const rag = await purgeAllWorkspaces().catch(() => ({ deleted: 0, failed: -1 }))
    return { reset: true, ragCleanupFailed: rag.failed !== 0 }
  })
}
