import { dialog, BrowserWindow } from 'electron'
import { writeFile } from 'fs/promises'
import { z } from 'zod'
import { handle } from './ipc'
import { csvContentsSchema, csvNameSchema } from '../shared/ipc-schemas'

export const registerExportHandlers = (): void => {
  // The destination is always chosen by the user in a native dialog; the
  // renderer only proposes a bare file name.
  handle(
    'export:saveCsv',
    z.tuple([csvNameSchema, csvContentsSchema]),
    async (event, defaultName, contents) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const options = {
        defaultPath: defaultName,
        filters: [{ name: 'CSV', extensions: ['csv'] }]
      }
      const { canceled, filePath } = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options)
      if (canceled || !filePath) return { saved: false }
      await writeFile(filePath, contents, 'utf8')
      return { saved: true, filePath }
    }
  )
}
