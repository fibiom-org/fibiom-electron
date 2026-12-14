import { loadModel, textToSpeech, transcribe } from '@qvac/sdk'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerSpeechHandlers } from './speech'
import { captureHandlers, fakeIpcEvent } from '../test/helpers'

let handlers: Awaited<ReturnType<typeof captureHandlers>>

describe('speech — Whisper STT and Supertonic TTS', () => {
  beforeAll(async () => {
    handlers = await captureHandlers(registerSpeechHandlers)
  })

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.mocked(loadModel).mockImplementation(
      (async (opts: { modelType: string }) => `${opts.modelType}-1`) as never
    )
  })

  it('transcribes PCM audio with Whisper, loading the model only once', async () => {
    vi.mocked(transcribe).mockResolvedValue('  how much is left?  ' as never)
    const pcm = new Uint8Array([0, 1, 2, 3])

    expect(await handlers.get('speech:transcribe')!(fakeIpcEvent().event, pcm)).toBe(
      'how much is left?'
    )
    await handlers.get('speech:transcribe')!(fakeIpcEvent().event, pcm)

    const whisperLoads = vi.mocked(loadModel).mock.calls.filter(([o]) => o.modelType === 'whisper')
    expect(whisperLoads).toHaveLength(1)
    expect(vi.mocked(transcribe).mock.calls[0][0]).toMatchObject({ modelId: 'whisper-1' })
  })

  it('returns empty audio for blank text without loading TTS', async () => {
    const out = (await handlers.get('speech:speak')!(fakeIpcEvent().event, '   ')) as Uint8Array
    expect(out.byteLength).toBe(0)
    expect(textToSpeech).not.toHaveBeenCalled()
  })

  it('wraps TTS samples into a valid 16-bit mono WAV, clamping out-of-range samples', async () => {
    vi.mocked(textToSpeech).mockReturnValue({
      buffer: Promise.resolve([0, 1000, -40000, 40000])
    } as never)

    const wav = (await handlers.get('speech:speak')!(fakeIpcEvent().event, 'Hello')) as Uint8Array
    const view = new DataView(wav.buffer)
    const str = (o: number, n: number) => String.fromCharCode(...wav.subarray(o, o + n))

    expect(str(0, 4)).toBe('RIFF')
    expect(str(8, 4)).toBe('WAVE')
    expect(str(36, 4)).toBe('data')
    expect(view.getUint16(22, true)).toBe(1) // mono
    expect(view.getUint16(34, true)).toBe(16) // bits per sample
    expect(view.getUint32(40, true)).toBe(8) // 4 samples × 2 bytes
    expect(wav.byteLength).toBe(44 + 8)
    expect([0, 1, 2, 3].map((i) => view.getInt16(44 + i * 2, true))).toEqual([
      0, 1000, -32768, 32767
    ])
  })

  it('logs the transcript size, never the transcript itself', async () => {
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a) => void logs.push(a.join(' ')))
    vi.mocked(transcribe).mockResolvedValue('my salary is SECRET-9000' as never)
    await handlers.get('speech:transcribe')!(fakeIpcEvent().event, new Uint8Array([1, 2]))
    expect(logs.join('\n')).toMatch(/transcribed 2 bytes → \d+ chars/)
    expect(logs.join('\n')).not.toContain('SECRET')
  })
})
