import { z } from 'zod'

/**
 * DTO schemas for every renderer → main IPC call. They are enforced in the main
 * process (src/main/ipc.ts); React form validation is only a UX convenience.
 * This module has no Node or DOM dependencies so both sides can import it.
 */

export const MAX_AMOUNT = 1_000_000_000_000

export const idSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
/** Project ids travel as strings in the projects/plan API, as numbers elsewhere. */
export const projectIdSchema = z.union([
  idSchema,
  z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .transform(Number)
])
export const uuidSchema = z.string().uuid()

const isRealDate = (s: string): boolean => {
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}
export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
  .refine(isRealDate, 'Not a real calendar date')

export const amountSchema = z.number().finite().positive().max(MAX_AMOUNT)
export const signedMoneySchema = z.number().finite().min(-MAX_AMOUNT).max(MAX_AMOUNT)
export const nonNegativeMoneySchema = z.number().finite().min(0).max(MAX_AMOUNT)

export const currencySchema = z.enum(['USD', 'EUR', 'GBP', 'PLN'])

export const categoryColorSchema = z.enum([
  'amber',
  'sky',
  'emerald',
  'violet',
  'rose',
  'indigo',
  'teal',
  'zinc'
])

export const categoryOptionSchema = z.object({
  value: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(64),
  color: categoryColorSchema,
  icon: z.string().max(16)
})

// ── transactions ────────────────────────────────────────────────────────────
export const transactionInputSchema = z.strictObject({
  projectId: idSchema,
  type: z.enum(['income', 'expense']),
  amount: amountSchema,
  date: isoDateSchema,
  description: z.string().trim().max(200).nullish(),
  /** Category chosen in the UI; resolved (or created) by label in main. */
  category: categoryOptionSchema.nullable()
})
export type TransactionInputDto = z.input<typeof transactionInputSchema>

export const transactionListFilterSchema = z
  .strictObject({
    /** inclusive */
    from: isoDateSchema.optional(),
    /** exclusive */
    to: isoDateSchema.optional()
  })
  .optional()
export type TransactionListFilterDto = z.input<typeof transactionListFilterSchema>

// ── projects / payments / employees / plan ─────────────────────────────────
// These use z.object (unknown keys are STRIPPED, not rejected): the existing
// forms pass extra UI fields (e.g. `reason` on create). Main only ever reads the
// declared fields, so stripping keeps the same guarantee.
export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(100),
  currency: currencySchema,
  initialCash: nonNegativeMoneySchema.optional(),
  description: z.string().max(500).optional(),
  type: z.enum(['personal', 'business']).optional()
})

const paymentFields = {
  direction: z.enum(['expense', 'income']),
  vendor: z.string().trim().min(1).max(200),
  amount: amountSchema,
  type: z.enum(['recurring', 'one-time']),
  category: z.string().trim().min(1).max(64),
  date: isoDateSchema.nullable(),
  billingDay: z.number().int().min(1).max(31).nullable(),
  note: z.string().max(1000).nullable()
}

type PaymentShape = {
  type: 'recurring' | 'one-time'
  date: string | null
  billingDay: number | null
}
const paymentRules = <T extends PaymentShape>(v: T, ctx: z.RefinementCtx): void => {
  if (v.type === 'one-time' && !v.date) {
    ctx.addIssue({ code: 'custom', message: 'one-time payments need a date', path: ['date'] })
  }
  if (v.type === 'recurring' && v.billingDay === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'recurring payments need a billing day',
      path: ['billingDay']
    })
  }
}

export const paymentInputSchema = z.object(paymentFields).superRefine(paymentRules)
export const updatePaymentInputSchema = z
  .object({ ...paymentFields, reason: z.string().max(500) })
  .superRefine(paymentRules)
export const deleteReasonSchema = z.object({ reason: z.string().trim().min(1).max(500) })

const employeeFields = {
  name: z.string().trim().min(1).max(200),
  salary: nonNegativeMoneySchema
}
export const employeeInputSchema = z.object(employeeFields)
export const updateEmployeeInputSchema = z.object({
  ...employeeFields,
  reason: z.string().max(500)
})

export const planPeriodSchema = z.object({
  granularity: z.enum(['month', 'quarter']),
  month: z.number().int().min(1).max(12),
  year: z.number().int().min(1970).max(2200)
})
export const planTargetInputSchema = z.object({
  metric: z.enum(['revenue', 'burn', 'cash', 'mrr', 'runway']),
  targetValue: signedMoneySchema,
  operator: z.enum(['gte', 'lte', 'eq'])
})
export const planTargetInputsSchema = z.array(planTargetInputSchema).max(20)

// ── chat / documents / settings / misc ─────────────────────────────────────
export const MAX_CHAT_MESSAGE_CHARS = 20_000
/** The renderer may only author user and assistant turns; system turns are main-only. */
export const chatRoleSchema = z.enum(['user', 'assistant'])
export const chatContentSchema = z.string().max(MAX_CHAT_MESSAGE_CHARS)
export const chatTitleSchema = z.string().trim().max(200)
export const titleStatusSchema = z.enum(['pending', 'ready', 'failed'])

export const filenameSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((s) => !s.includes('/') && !s.includes('\\') && !s.includes('\u0000'), {
    message: 'Filename must not contain path separators'
  })

export const MAX_PDF_BYTES = 25 * 1024 * 1024
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_AUDIO_BYTES = 50 * 1024 * 1024

export const bytesSchema = (max: number) =>
  z.instanceof(Uint8Array).refine((b) => b.byteLength > 0 && b.byteLength <= max, {
    message: `Expected 1..${max} bytes`
  })

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] as const
export const imageExtSchema = z
  .string()
  .transform((s) => s.toLowerCase())
  .pipe(z.enum(IMAGE_EXTENSIONS))

/** Settings the renderer may read/write. Anything else is main-internal. */
export const RENDERER_SETTING_KEYS = ['defaultCurrency', 'transactionCategories'] as const
export const settingKeySchema = z.enum(RENDERER_SETTING_KEYS)
export const settingValueSchema = z.string().max(64 * 1024)

export const masterKeySchema = z.string().max(1024)
export const modelIdSchema = z.string().min(1).max(64)
export const csvNameSchema = filenameSchema
export const csvContentsSchema = z.string().max(50 * 1024 * 1024)
export const speakTextSchema = z.string().max(MAX_CHAT_MESSAGE_CHARS)
export const visionPromptSchema = z.string().max(8_000).optional()
