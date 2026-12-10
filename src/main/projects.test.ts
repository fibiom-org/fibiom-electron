import { beforeEach, describe, expect, it } from 'vitest'
import * as projects from './projects'
import * as secureStore from './secure-store'
import { freshStore } from '../test/helpers'
import type { PaymentInput } from './finance-types'

const payment: PaymentInput = {
  direction: 'expense',
  vendor: '  AWS  ',
  amount: 120,
  type: 'recurring',
  category: 'SaaS',
  date: null,
  billingDay: 5,
  note: '  infra  '
}

describe('projects repository (encrypted DB)', () => {
  let projectId: string

  beforeEach(async () => {
    await freshStore()
    projectId = projects.createProject({
      name: '  Startup  ',
      currency: 'USD',
      initialCash: 5000,
      description: '  '
    }).id
  })

  it('creates a trimmed project with a cash account holding the initial cash', () => {
    const project = projects.hydrate().projects.find((p) => p.id === projectId)!
    expect(project).toMatchObject({
      name: 'Startup',
      type: 'business',
      currency: 'USD',
      initialCash: 5000,
      description: null
    })
    const accounts = secureStore.query(
      'SELECT name, type, initial_balance FROM accounts WHERE project_id = ?',
      [Number(projectId)]
    )
    expect(accounts).toEqual([{ name: 'Cash', type: 'cash', initial_balance: 5000 }])
  })

  it('adds a payment with trimmed text fields', () => {
    const p = projects.addPayment(projectId, payment)
    expect(p).toMatchObject({
      projectId,
      vendor: 'AWS',
      note: 'infra',
      amount: 120,
      billingDay: 5,
      deletedAt: null,
      history: []
    })
    expect(p.id).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('records a history entry describing what changed and why', () => {
    const p = projects.addPayment(projectId, payment)
    const updated = projects.updatePayment(p.id, {
      ...payment,
      vendor: 'AWS',
      note: 'infra',
      amount: 150,
      reason: '  price increase '
    })!

    expect(updated.amount).toBe(150)
    expect(updated.history).toHaveLength(1)
    expect(updated.history[0]).toMatchObject({
      summary: 'amount: 120 → 150',
      reason: 'price increase'
    })
  })

  it('skips the write and history when nothing changed', () => {
    const p = projects.addPayment(projectId, payment)
    const same = projects.updatePayment(p.id, {
      ...payment,
      vendor: 'AWS',
      note: 'infra',
      reason: 'noop'
    })!
    expect(same.history).toEqual([])
  })

  it('soft-deletes payments and refuses to edit them afterwards', () => {
    const p = projects.addPayment(projectId, payment)
    const deleted = projects.deletePayment(p.id, { reason: 'cancelled' })!

    expect(deleted.deletedAt).not.toBeNull()
    expect(deleted.history.at(-1)).toMatchObject({ summary: 'deleted', reason: 'cancelled' })
    expect(projects.deletePayment(p.id, { reason: 'again' })).toBeNull()
    expect(projects.updatePayment(p.id, { ...payment, reason: 'x' })).toBeNull()
    expect(projects.updatePayment('missing', { ...payment, reason: 'x' })).toBeNull()
  })

  it('manages employees with change history and soft delete', () => {
    const e = projects.addEmployee(projectId, { name: ' Ann ', salary: 3000 })
    expect(e).toMatchObject({ name: 'Ann', salary: 3000, deletedAt: null })

    const raised = projects.updateEmployee(e.id, { name: 'Ann', salary: 3500, reason: 'review' })!
    expect(raised.history[0]).toMatchObject({ summary: 'salary: 3000 → 3500', reason: 'review' })

    const gone = projects.deleteEmployee(e.id, { reason: 'left' })!
    expect(gone.deletedAt).not.toBeNull()
    expect(projects.updateEmployee(e.id, { name: 'Ann', salary: 1, reason: 'x' })).toBeNull()
  })

  it('replaces plan targets for the same (normalised) period only', () => {
    const q2 = { granularity: 'quarter' as const, month: 5, year: 2026 }
    const saved = projects.savePlanTargets(projectId, q2, [
      { metric: 'revenue', targetValue: 10000, operator: 'gte' }
    ])
    expect(saved[0].period).toEqual({ granularity: 'quarter', month: 4, year: 2026 })

    projects.savePlanTargets(projectId, { granularity: 'month', month: 1, year: 2026 }, [
      { metric: 'burn', targetValue: 500, operator: 'lte' }
    ])
    // Same quarter, different month inside it → replaces the Q2 targets.
    projects.savePlanTargets(projectId, { ...q2, month: 6 }, [
      { metric: 'cash', targetValue: 1, operator: 'gte' },
      { metric: 'mrr', targetValue: 2, operator: 'gte' }
    ])

    const targets = projects.hydrate().planTargets.filter((t) => t.projectId === projectId)
    expect(targets.map((t) => t.metric).sort()).toEqual(['burn', 'cash', 'mrr'])
  })

  it('hydrate returns payments with their history attached', () => {
    const p = projects.addPayment(projectId, payment)
    projects.deletePayment(p.id, { reason: 'r' })
    const hydrated = projects.hydrate().payments.find((x) => x.id === p.id)!
    expect(hydrated.history).toHaveLength(1)
  })
})
