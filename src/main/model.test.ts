import { getModelInfo, loadModel, unloadModel } from '@qvac/sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as model from './model'
import { DEFAULT_MODEL_ID, MODELS, modelDownloadSize } from './model-registry'
import { getSetting, setSetting } from './settings'
import { freshStore } from '../test/helpers'

describe('shared multimodal model lifecycle', () => {
  beforeEach(async () => {
    await freshStore()
    await model.unloadSharedModel()
    vi.clearAllMocks()
    let n = 0
    vi.mocked(loadModel).mockImplementation((async () => `handle-${++n}`) as never)
    vi.mocked(getModelInfo).mockResolvedValue({ isCached: false } as never)
  })

  it('registry offers three models with Qwen3-VL 2B as default', () => {
    expect(MODELS.map((m) => m.id)).toEqual(['qwen3vl-2b', 'smolvlm2-500m', 'gemma4-4b'])
    expect(DEFAULT_MODEL_ID).toBe('qwen3vl-2b')
    expect(modelDownloadSize(MODELS[0])).toBe(1100) // weights + vision projector
  })

  it('loads the active model once and reuses the handle', async () => {
    const a = await model.ensureModel(() => {})
    const b = await model.ensureModel(() => {})
    expect(a).toBe('handle-1')
    expect(b).toBe('handle-1')
    expect(loadModel).toHaveBeenCalledTimes(1)
    expect(vi.mocked(loadModel).mock.calls[0][0]).toMatchObject({
      modelType: 'llm',
      modelConfig: { ctx_size: 4096, tools: true }
    })
  })

  it('deduplicates concurrent load requests', async () => {
    const [a, b] = await Promise.all([model.ensureModel(() => {}), model.ensureModel(() => {})])
    expect(a).toBe(b)
    expect(loadModel).toHaveBeenCalledTimes(1)
  })

  it('reports download progress as a single percentage', async () => {
    vi.mocked(loadModel).mockImplementation((async (opts: {
      onProgress?: (u: unknown) => void
    }) => {
      opts.onProgress?.({ fileSetInfo: { overallPercentage: 42 } })
      opts.onProgress?.({ percentage: 99 })
      return 'h'
    }) as never)
    const progress: (number | null)[] = []
    await model.ensureModel((p) => progress.push(p))
    expect(progress).toEqual([42, 99])
  })

  it('switching models persists the choice and unloads the previous one', async () => {
    await model.ensureModel(() => {})
    const list = await model.selectModel('gemma4-4b', () => {})

    expect(getSetting('activeModelId')).toBe('gemma4-4b')
    expect(unloadModel).toHaveBeenCalledWith({ modelId: 'handle-1', clearStorage: false })
    expect(list.find((m) => m.active)?.id).toBe('gemma4-4b')
    expect(list.find((m) => m.loaded)?.id).toBe('gemma4-4b')
  })

  it('rejects unknown models and falls back to default for a stale setting', async () => {
    await expect(model.selectModel('gpt-9', () => {})).rejects.toThrow('Unknown model: gpt-9')
    setSetting('activeModelId', 'removed-model')
    expect(model.getActiveModelId()).toBe(DEFAULT_MODEL_ID)
  })

  it('status: ready only when both weight files are cached', async () => {
    vi.mocked(getModelInfo).mockImplementation(
      async ({ name }: { name: string }) => ({ isCached: name === 'qwen-main' }) as never
    )
    expect(await model.readStatus()).toEqual({ ready: false, loaded: false })

    vi.mocked(getModelInfo).mockResolvedValue({ isCached: true } as never)
    expect(await model.readStatus()).toEqual({ ready: true, loaded: false })

    await model.ensureModel(() => {})
    expect(await model.readStatus()).toEqual({ ready: true, loaded: true })
  })
})
