import { app, shell, BrowserWindow, session } from 'electron'
import { join } from 'path'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import { isTrustedRendererUrl } from './ipc'
import { registerAuthHandlers } from './auth-handlers'
import { registerVisionHandlers } from './vision'
import { registerSpeechHandlers } from './speech'
import { registerChatHandlers } from './chat-handlers'
import { registerLlmHandlers } from './llm'
import { registerModelHandlers } from './model-handlers'
import { registerSettingsHandlers } from './settings-handlers'
import { registerExportHandlers } from './export-handlers'
import { registerDocumentHandlers } from './document-handlers'
import { registerProjectHandlers } from './project-handlers'
import { registerTransactionHandlers } from './transaction-handlers'

// resources/ ships via packagerConfig.extraResource (packaged) and sits at the
// app root in dev. macOS ignores the BrowserWindow icon (uses the bundle icon).
const iconPath = app.isPackaged
  ? join(process.resourcesPath, 'resources', 'icon.png')
  : join(app.getAppPath(), 'resources', 'icon.png')

/** Only plain web links leave the app, and only via the user's browser. */
const isExternalWebUrl = (url: string): boolean => {
  try {
    const { protocol } = new URL(url)
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1024,
    height: 720,
    icon: iconPath,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      // The preload only uses contextBridge + ipcRenderer, so it runs sandboxed.
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isExternalWebUrl(details.url)) shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // The window only ever shows the bundled renderer. Any navigation away from
  // it (a link, a redirect, injected script) is blocked.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow.webContents.getURL()) {
      event.preventDefault()
      if (isExternalWebUrl(url)) shell.openExternal(url)
    }
  })
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault())

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`))
  }
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.electron')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // Microphone (voice input) only, and only for the app's own document.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    callback(permission === 'media' && isTrustedRendererUrl(details.requestingUrl))
  })
  // Checks only carry an origin ("file://" when packaged), so judge the frame's document instead.
  session.defaultSession.setPermissionCheckHandler(
    (wc, permission) => permission === 'media' && !!wc && isTrustedRendererUrl(wc.getURL())
  )

  registerAuthHandlers()
  registerTransactionHandlers()
  registerVisionHandlers()
  registerSpeechHandlers()
  registerChatHandlers()
  registerLlmHandlers()
  registerModelHandlers()
  registerSettingsHandlers()
  registerExportHandlers()
  registerDocumentHandlers()
  registerProjectHandlers()

  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
