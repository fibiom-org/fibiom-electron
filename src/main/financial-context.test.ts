import { beforeEach, describe, expect, it } from 'vitest'
import * as chat from './chat'
import { buildFinancialContext, projectIdForChat } from './financial-context'
import * as secureStore from './secure-store'
import { getSetting, setSetting } from './settings'
import { createEmptyProject, freshStore } from '../test/helpers'

describe('financial context snapshot for the system prompt', () => {
  beforeEach(freshStore)

  it('describes an empty project honestly', () => {
    const id = createEmptyProject('Empty', 'USD')
    const ctx = buildFinancialContext(id)
    expect(ctx).toContain('Project: Empty (business, base currency USD)')
    expect(ctx).toContain('No transactions recorded yet.')
  })

  it('returns a placeholder for a missing project', () => {
    expect(buildFinancialContext(12345)).toBe('No project data is available yet.')
  })

  it('includes balances, goals and recent transactions', () => {
    const id = createEmptyProject('Shop', 'EUR')
    secureStore.exec(
      "INSERT INTO accounts (project_id, name, type, currency, initial_balance) VALUES (?, 'Bank', 'bank', 'EUR', 100)",
      [id]
    )
    secureStore.exec(
      "INSERT INTO transactions (project_id, account_id, amount, type, date, description) VALUES (?, (SELECT id FROM accounts WHERE project_id = ?), 40, 'expense', '2026-01-05', 'rent')",
      [id, id]
    )
    secureStore.exec(
      "INSERT INTO goals (project_id, name, target_amount, current_amount) VALUES (?, 'Fund', 500, 100)",
      [id]
    )

    const ctx = buildFinancialContext(id)
    expect(ctx).toContain('- Bank [bank]: 60.00 EUR')
    expect(ctx).toContain('- Fund: 100.00 / 500.00 EUR')
    expect(ctx).toContain('2026-01-05 expense 40.00 EUR — rent')
  })

  it('maps a chat to its project', () => {
    const id = createEmptyProject()
    const c = chat.createChat(id)
    expect(projectIdForChat(c.id)).toBe(id)
    expect(projectIdForChat(999)).toBeNull()
  })

  it('settings are a simple upsert key/value store', () => {
    expect(getSetting('currency')).toBeNull()
    setSetting('currency', 'EUR')
    setSetting('currency', 'USD')
    expect(getSetting('currency')).toBe('USD')
  })
})
