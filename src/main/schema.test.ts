import Database from 'better-sqlite3-multiple-ciphers'
import { describe, expect, it } from 'vitest'
import { runMigrations } from './schema'

const tables = (db: Database.Database): string[] =>
  (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
      name: string
    }[]
  ).map((t) => t.name)

const migrated = (): Database.Database => {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  runMigrations(db)
  return db
}

describe('schema migrations', () => {
  it('migrates an empty DB to the latest version with every table', () => {
    const db = migrated()
    expect(db.pragma('user_version', { simple: true })).toBe(6)
    expect(tables(db)).toEqual(
      expect.arrayContaining([
        'users',
        'projects',
        'accounts',
        'categories',
        'transactions',
        'receipts',
        'budgets',
        'goals',
        'chats',
        'chat_messages',
        'settings',
        'documents',
        'finance_payments',
        'finance_payment_history',
        'finance_employees',
        'finance_employee_history',
        'plan_targets'
      ])
    )
    expect(tables(db)).not.toContain('ai_chats')
  })

  it('is idempotent: running again changes nothing', () => {
    const db = migrated()
    const before = tables(db)
    runMigrations(db)
    expect(db.pragma('user_version', { simple: true })).toBe(6)
    expect(tables(db)).toEqual(before)
  })

  it('enforces CHECK constraints on enums', () => {
    const db = migrated()
    db.prepare("INSERT INTO users (master_password_hash) VALUES ('h')").run()
    expect(() =>
      db
        .prepare(
          "INSERT INTO projects (user_id, name, type, currency) VALUES (1, 'P', 'invalid', 'EUR')"
        )
        .run()
    ).toThrow(/CHECK constraint failed/)
  })

  it('cascades project deletion to dependent rows', () => {
    const db = migrated()
    db.prepare("INSERT INTO users (master_password_hash) VALUES ('h')").run()
    db.prepare(
      "INSERT INTO projects (user_id, name, type, currency) VALUES (1, 'P', 'business', 'EUR')"
    ).run()
    db.prepare("INSERT INTO chats (project_id, title) VALUES (1, 'c')").run()
    db.prepare("INSERT INTO chat_messages (chat_id, role, content) VALUES (1, 'user', 'hi')").run()
    db.prepare(
      "INSERT INTO finance_payments (id, project_id, direction, vendor, amount, type, category) VALUES ('p1', 1, 'expense', 'AWS', 10, 'recurring', 'SaaS')"
    ).run()

    db.prepare('DELETE FROM projects WHERE id = 1').run()

    for (const t of ['chats', 'chat_messages', 'finance_payments']) {
      expect(db.prepare(`SELECT count(*) AS n FROM ${t}`).get()).toEqual({ n: 0 })
    }
  })

  it('moves legacy ai_chats (v1) into one conversation per project', () => {
    const db = new Database(':memory:')
    db.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, master_password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
        name TEXT NOT NULL, type TEXT NOT NULL, currency TEXT NOT NULL, description TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE ai_chats (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL,
        role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL);
      INSERT INTO users (master_password_hash) VALUES ('h');
      INSERT INTO projects (user_id, name, type, currency) VALUES (1, 'A', 'business', 'EUR');
      INSERT INTO projects (user_id, name, type, currency) VALUES (1, 'B', 'personal', 'USD');
      INSERT INTO ai_chats (project_id, role, content, created_at) VALUES
        (1, 'user', 'q1', '2026-01-01 10:00:00'),
        (1, 'assistant', 'a1', '2026-01-01 10:00:01'),
        (2, 'user', 'q2', '2026-01-02 10:00:00');
    `)
    db.pragma('user_version = 1')

    runMigrations(db)

    expect(tables(db)).not.toContain('ai_chats')
    const chats = db.prepare('SELECT project_id, title_status FROM chats ORDER BY id').all()
    expect(chats).toEqual([
      { project_id: 1, title_status: 'pending' },
      { project_id: 2, title_status: 'pending' }
    ])
    const messages = db
      .prepare('SELECT chat_id, role, content FROM chat_messages ORDER BY id')
      .all()
    expect(messages).toEqual([
      { chat_id: 1, role: 'user', content: 'q1' },
      { chat_id: 1, role: 'assistant', content: 'a1' },
      { chat_id: 2, role: 'user', content: 'q2' }
    ])
  })
})
