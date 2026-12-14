import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'

// Every test file gets its own throwaway directory. The encrypted DB and its
// auth.json live there — never in the developer's real `db/` folder.
const TEST_DIR = mkdtempSync(join(tmpdir(), 'fibiom-test-'))

// Globals that @electron-forge/plugin-vite injects at build time. Tests run as
// the packaged build would: no dev server, renderer loaded from index.html.
Object.assign(globalThis, {
  MAIN_WINDOW_VITE_DEV_SERVER_URL: undefined,
  MAIN_WINDOW_VITE_NAME: 'main_window'
})

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => TEST_DIR },
  ipcMain: { handle: vi.fn() },
  dialog: { showSaveDialog: vi.fn(), showMessageBox: vi.fn() },
  utilityProcess: { fork: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn() }
}))

vi.mock('../main/db-path', () => ({
  devDbBaseDir: () => TEST_DIR,
  devDbFilePath: () => join(TEST_DIR, 'app.sqlite'),
  devDbMetaFilePath: () => join(TEST_DIR, 'auth.json')
}))

// The real SDK spawns a native inference worker; tests never load it.
vi.mock('@qvac/sdk', () => ({
  completion: vi.fn(),
  loadModel: vi.fn(),
  unloadModel: vi.fn(),
  getModelInfo: vi.fn(),
  embed: vi.fn(),
  ragSaveEmbeddings: vi.fn(),
  ragSearch: vi.fn(),
  ragDeleteEmbeddings: vi.fn(),
  ragListWorkspaces: vi.fn(async () => []),
  ragCloseWorkspace: vi.fn(),
  ragDeleteWorkspace: vi.fn(),
  ContextOverflowError: class ContextOverflowError extends Error {},
  transcribe: vi.fn(),
  textToSpeech: vi.fn(),
  QWEN3VL_2B_MULTIMODAL_Q4_K: { name: 'qwen-main', expectedSize: 1000 },
  MMPROJ_QWEN3VL_2B_MULTIMODAL_Q4_K: { name: 'qwen-proj', expectedSize: 100 },
  SMOLVLM2_500M_MULTIMODAL_Q8_0: { name: 'smol-main', expectedSize: 500 },
  MMPROJ_SMOLVLM2_500M_MULTIMODAL_Q8_0: { name: 'smol-proj', expectedSize: 50 },
  GEMMA4_4B_MULTIMODAL_Q4_K_M: { name: 'gemma-main', expectedSize: 4000 },
  MMPROJ_GEMMA4_4B_MULTIMODAL_F16: { name: 'gemma-proj', expectedSize: 400 },
  EMBEDDINGGEMMA_300M_Q4_0: { name: 'embeddinggemma' },
  WHISPER_BASE_Q8_0: { name: 'whisper' },
  TTS_EN_SUPERTONIC_Q8_0: { src: { name: 'tts' } }
}))
