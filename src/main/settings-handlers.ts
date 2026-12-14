import { z } from 'zod'
import { handle } from './ipc'
import { settingKeySchema, settingValueSchema } from '../shared/ipc-schemas'
import { getSetting, setSetting } from './settings'

// Only renderer preferences are reachable here. Main-owned settings (e.g. the
// active model) change through their own validated channels.
export const registerSettingsHandlers = (): void => {
  handle('settings:get', z.tuple([settingKeySchema]), (_e, key) => getSetting(key))

  handle('settings:set', z.tuple([settingKeySchema, settingValueSchema]), (_e, key, value) =>
    setSetting(key, value)
  )
}
