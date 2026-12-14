/**
 * Reproducible on-device model benchmark + tool-calling check (REAL inference,
 * no mocks). Uses the same model constants, ctx size and tool definitions as
 * the app, against synthetic prompts (no user data).
 *
 *   yarn benchmark                      # all models in the registry
 *   yarn benchmark smolvlm2-500m        # one model
 *   BENCH_RUNS=3 yarn benchmark qwen3vl-2b
 *
 * Writes artifacts/benchmark-<model>-<timestamp>.json with device info.
 * Measures: load time, TTFT, tokens/s, peak RSS of this process + the QVAC
 * worker processes, tool-call latency and correctness.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { arch, cpus, platform, release, totalmem } from 'node:os'
import { join } from 'node:path'
import { completion, loadModel, unloadModel, close, type Tool } from '@qvac/sdk'
import { MODELS, type ModelOption } from '../src/main/model-registry'
import { CTX_SIZE } from '../src/main/context-budget'

const RUNS = Number(process.env.BENCH_RUNS ?? 1)

// Same shape as the app's financial tools (src/main/financial-tools.ts).
const TOOLS: Tool[] = [
  {
    type: 'function',
    name: 'sum_spending',
    description:
      'Sum total expense (or income) over a period, optionally for one category. Use for "how much did I spend on X" questions.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['income', 'expense'], description: 'Which side to total' },
        category: { type: 'string', description: 'Category name' },
        since: { type: 'string', description: 'Earliest date, ISO YYYY-MM-DD' },
        until: { type: 'string', description: 'Latest date, ISO YYYY-MM-DD' }
      },
      required: []
    }
  },
  {
    type: 'function',
    name: 'account_balances',
    description: 'Current balance of every account in the project, plus the total.',
    parameters: { type: 'object', properties: {}, required: [] }
  },
  {
    type: 'function',
    name: 'list_transactions',
    description:
      'List individual transactions, newest first. Filter by type, category and date range.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['income', 'expense', 'transfer'] },
        category: { type: 'string' },
        since: { type: 'string' },
        until: { type: 'string' },
        limit: { type: 'integer' }
      },
      required: []
    }
  }
]

const SYSTEM = 'You are a finance assistant. Use the tools to answer questions about the user data.'

interface ToolCase {
  prompt: string
  expectTool: string
  expectArgs?: Record<string, (v: unknown) => boolean>
}
const TOOL_CASES: ToolCase[] = [
  {
    prompt: 'How much did I spend on Food in March 2026?',
    expectTool: 'sum_spending',
    expectArgs: { category: (v) => typeof v === 'string' && /food/i.test(v) }
  },
  { prompt: 'What are my current account balances?', expectTool: 'account_balances' },
  {
    prompt: 'Show my last 5 expense transactions.',
    expectTool: 'list_transactions',
    expectArgs: { type: (v) => v === 'expense' }
  }
]

const sampleRssMb = (): number => {
  // This process plus every descendant (the QVAC worker runs out-of-process).
  try {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' })
    const rows = out
      .trim()
      .split('\n')
      .map((l) => l.trim().split(/\s+/).map(Number))
    const tree = new Set([process.pid])
    let grew = true
    while (grew) {
      grew = false
      for (const [pid, ppid] of rows) {
        if (tree.has(ppid) && !tree.has(pid)) {
          tree.add(pid)
          grew = true
        }
      }
    }
    return rows.filter(([pid]) => tree.has(pid)).reduce((s, [, , rss]) => s + rss, 0) / 1024
  } catch {
    return Number.NaN
  }
}

const deviceInfo = () => ({
  platform: platform(),
  release: release(),
  arch: arch(),
  cpu: cpus()[0]?.model ?? 'unknown',
  cores: cpus().length,
  totalRamGb: Math.round((totalmem() / 1024 ** 3) * 10) / 10
})

const bench = async (option: ModelOption) => {
  let peak = 0
  const sampler = setInterval(() => (peak = Math.max(peak, sampleRssMb())), 250)
  const result: Record<string, unknown> = {
    model: option.id,
    device: deviceInfo(),
    ctxSize: CTX_SIZE
  }
  try {
    const t0 = performance.now()
    const modelId = await loadModel({
      modelSrc: option.model,
      modelType: 'llm',
      modelConfig: { ctx_size: CTX_SIZE, projectionModelSrc: option.mmproj, tools: true }
    })
    result.loadMs = Math.round(performance.now() - t0)

    // Plain generation: TTFT and throughput.
    const gen: unknown[] = []
    for (let i = 0; i < RUNS; i++) {
      const start = performance.now()
      let ttft: number | null = null
      const run = completion({
        modelId,
        history: [
          { role: 'system', content: 'You are a concise assistant.' },
          { role: 'user', content: 'Explain in about 80 words what a monthly budget is.' }
        ],
        stream: true,
        generationParams: { predict: 160, temp: 0 }
      })
      for await (const ev of run.events) {
        if (ev.type === 'contentDelta' && ttft === null) ttft = performance.now() - start
      }
      const final = await run.final
      gen.push({
        wallTtftMs: ttft === null ? null : Math.round(ttft),
        sdkStats: final.stats,
        totalMs: Math.round(performance.now() - start)
      })
    }
    result.generation = gen

    // Tool calling: does the model emit the right call with valid arguments?
    const tools: unknown[] = []
    for (const c of TOOL_CASES) {
      const start = performance.now()
      try {
        const run = completion({
          modelId,
          history: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: c.prompt }
          ],
          tools: TOOLS,
          stream: true,
          generationParams: { predict: 256, temp: 0 }
        })
        const errors: unknown[] = []
        for await (const ev of run.events) if (ev.type === 'toolError') errors.push(ev)
        const final = await run.final
        const call = final.toolCalls[0]
        const args = (call?.arguments ?? {}) as Record<string, unknown>
        const argsOk = Object.entries(c.expectArgs ?? {}).every(([k, ok]) => ok(args[k]))
        tools.push({
          prompt: c.prompt,
          expectedTool: c.expectTool,
          calledTools: final.toolCalls.map((t) => t.name),
          arguments: final.toolCalls.map((t) => t.arguments),
          toolErrors: errors.length,
          correctTool: call?.name === c.expectTool,
          correctArgs: call?.name === c.expectTool && argsOk,
          textInsteadOfCall:
            final.toolCalls.length === 0 ? final.contentText.slice(0, 200) : undefined,
          ms: Math.round(performance.now() - start)
        })
      } catch (err) {
        tools.push({ prompt: c.prompt, error: (err as Error).message })
      }
    }
    result.toolCalling = tools
    const ok = tools.filter((t) => (t as { correctArgs?: boolean }).correctArgs).length
    result.toolCallingScore = `${ok}/${TOOL_CASES.length}`

    await unloadModel({ modelId, clearStorage: false })
  } catch (err) {
    result.error = (err as Error).message
  } finally {
    clearInterval(sampler)
    result.peakRssMb = Math.round(peak)
  }
  return result
}

const main = async (): Promise<void> => {
  const only = process.argv[2]
  const options = MODELS.filter((m) => !only || m.id === only)
  if (options.length === 0) throw new Error(`Unknown model ${only}`)
  mkdirSync('artifacts', { recursive: true })
  for (const option of options) {
    console.log(`[bench] ${option.id} …`)
    const result = await bench(option)
    const file = join('artifacts', `benchmark-${option.id}-${Date.now()}.json`)
    writeFileSync(file, JSON.stringify(result, null, 2))
    console.log(JSON.stringify(result, null, 2))
    console.log(`[bench] wrote ${file}`)
  }
  await close()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
