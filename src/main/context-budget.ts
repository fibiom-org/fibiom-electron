/**
 * Context-window budgeting for the chat model.
 *
 * QVAC does not expose the model tokenizer, so token counts are ESTIMATED,
 * deliberately on the high side: every ASCII digit counts as one token (Qwen
 * and Gemma tokenizers split numbers per digit, and financial context is
 * digit-heavy), every other UTF-8 byte as 1/3 token (real English BPE is
 * ~1/4), plus a fixed per-message overhead for chat-template tokens. The real
 * prompt size is reported by the SDK after each call (stats.promptTokens) and
 * logged, so the estimate can be checked against reality.
 */

export const CTX_SIZE = 4096
/** Tokens kept free for the answer; also passed to the model as `predict`. */
export const RESPONSE_RESERVE = 768
/** Template/role tokens per message (estimate). */
const MESSAGE_OVERHEAD = 8
/** Absorbs estimation error. */
const SAFETY_MARGIN = 128

export const MAX_TOOL_RESULT_CHARS = 2_000

export const estimateTokens = (text: string): number => {
  let digits = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c >= 48 && c <= 57) digits++
  }
  const otherBytes = Buffer.byteLength(text, 'utf8') - digits
  return digits + Math.ceil(otherBytes / 3)
}

export interface Msg {
  role: string
  content: string
}

export const messageTokens = (m: Msg): number => estimateTokens(m.content) + MESSAGE_OVERHEAD
export const historyTokens = (history: Msg[]): number =>
  history.reduce((sum, m) => sum + messageTokens(m), 0)

/** Prompt tokens available once the answer reserve and fixed parts are paid for. */
export const promptBudget = (fixedTokens: number, ctxSize = CTX_SIZE): number =>
  ctxSize - RESPONSE_RESERVE - SAFETY_MARGIN - fixedTokens

export class ContextBudgetError extends Error {
  constructor(
    readonly code: 'MESSAGE_TOO_LONG' | 'FIXED_PROMPT_TOO_LARGE',
    message: string
  ) {
    super(message)
  }
}

/** Keep whole lines from the top until `maxTokens`; mark the cut explicitly. */
export const truncateToTokens = (text: string, maxTokens: number): string => {
  if (estimateTokens(text) <= maxTokens) return text
  const marker = '\n[…truncated to fit the context window]'
  const budget = maxTokens - estimateTokens(marker)
  const out: string[] = []
  let used = 0
  for (const line of text.split('\n')) {
    const cost = estimateTokens(line) + 1
    if (used + cost > budget) {
      // A single over-long line: keep its head.
      if (out.length === 0 && budget > 0) out.push(line.slice(0, budget * 2))
      break
    }
    out.push(line)
    used += cost
  }
  return out.join('\n') + marker
}

/** Hits are kept in rank order while they fit. */
export const takeWithinBudget = (items: string[], maxTokens: number): string[] => {
  const kept: string[] = []
  let used = 0
  for (const item of items) {
    const cost = estimateTokens(item) + 2
    if (used + cost > maxTokens) break
    kept.push(item)
    used += cost
  }
  return kept
}
