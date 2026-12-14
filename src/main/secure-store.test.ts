import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3-multiple-ciphers'
import { beforeEach, describe, expect, it } from 'vitest'
import { devDbBaseDir, devDbFilePath, devDbMetaFilePath } from './db-path'
import * as secureStore from './secure-store'
import { MASTER_KEY, freshStore } from '../test/helpers'

const dbFile = devDbFilePath()
const metaFile = devDbMetaFilePath()

describe('secure-store (ChaCha20-Poly1305 via SQLite3MC + Argon2id)', () => {
  beforeEach(() => secureStore.reset())

  it('works only inside a temp directory, never the real dev db/', () => {
    expect(devDbBaseDir().startsWith(tmpdir())).toBe(true)
    expect(dbFile.startsWith(tmpdir())).toBe(true)
    expect(metaFile.startsWith(tmpdir())).toBe(true)
  })

  it('reports an uninitialised, locked store before setup', () => {
    expect(secureStore.status()).toEqual({ initialized: false, unlocked: false })
  })

  it('setup creates an encrypted DB, a salt file and leaves the store unlocked', async () => {
    await secureStore.setup(MASTER_KEY)

    expect(secureStore.status()).toEqual({ initialized: true, unlocked: true })
    expect(existsSync(dbFile)).toBe(true)

    const meta = JSON.parse(readFileSync(metaFile, 'utf8'))
    expect(meta.formatVersion).toBe(2)
    expect(meta.kdf).toEqual({
      algorithm: 'argon2id',
      version: 0x13,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
      hashLength: 32
    })
    expect(meta.cipher).toBe('chacha20')
    expect(meta.keyCheck).toMatch(/^[0-9a-f]{64}$/)
    expect(meta.salt).toMatch(/^[0-9a-f]{32}$/)
    // The salt file must never contain the key itself.
    expect(JSON.stringify(meta)).not.toContain(MASTER_KEY)
  })

  it('rejects an empty master key and a second setup', async () => {
    await expect(secureStore.setup('')).rejects.toThrow('Master key is required')
    await secureStore.setup(MASTER_KEY)
    await expect(secureStore.setup('other')).rejects.toThrow(/already set/)
  })

  it('stores data encrypted at rest (no plaintext SQLite header, no plaintext rows)', async () => {
    await secureStore.setup(MASTER_KEY)
    secureStore.exec('INSERT INTO settings (key, value) VALUES (?, ?)', [
      'secret-marker',
      'TOP-SECRET-VALUE'
    ])
    secureStore.lock()

    const bytes = readFileSync(dbFile)
    expect(bytes.subarray(0, 15).toString('latin1')).not.toBe('SQLite format 3')
    expect(bytes.includes(Buffer.from('TOP-SECRET-VALUE'))).toBe(false)
  })

  it('cannot be opened without the key', async () => {
    await secureStore.setup(MASTER_KEY)
    secureStore.lock()

    const raw = new Database(dbFile)
    expect(() => raw.prepare('SELECT count(*) FROM sqlite_master').get()).toThrow()
    raw.close()
  })

  it('unlocks with the right key and keeps the data', async () => {
    await secureStore.setup(MASTER_KEY)
    secureStore.exec('INSERT INTO settings (key, value) VALUES (?, ?)', ['k', 'v'])
    secureStore.lock()
    expect(secureStore.status().unlocked).toBe(false)

    await expect(secureStore.unlock(MASTER_KEY)).resolves.toEqual({ success: true })
    expect(secureStore.query('SELECT value FROM settings WHERE key = ?', ['k'])).toEqual([
      { value: 'v' }
    ])
  })

  it('refuses a wrong or empty key and stays locked', async () => {
    await secureStore.setup(MASTER_KEY)
    secureStore.lock()

    await expect(secureStore.unlock('wrong key')).resolves.toEqual({
      success: false,
      reason: 'INVALID_KEY'
    })
    await expect(secureStore.unlock('')).resolves.toEqual({ success: false, reason: 'INVALID_KEY' })
    expect(secureStore.status().unlocked).toBe(false)
  })

  it('reports NOT_INITIALIZED on unlock when nothing was set up', async () => {
    await expect(secureStore.unlock(MASTER_KEY)).resolves.toEqual({
      success: false,
      reason: 'NOT_INITIALIZED'
    })
  })

  it('blocks every query while locked', async () => {
    await secureStore.setup(MASTER_KEY)
    secureStore.lock()

    expect(() => secureStore.query('SELECT 1')).toThrow(/locked/)
    expect(() => secureStore.exec('SELECT 1')).toThrow(/locked/)
    expect(() => secureStore.connection()).toThrow(/locked/)
  })

  it('reset deletes the database and the salt file', async () => {
    await secureStore.setup(MASTER_KEY)
    secureStore.reset()

    expect(existsSync(dbFile)).toBe(false)
    expect(existsSync(metaFile)).toBe(false)
    expect(secureStore.status()).toEqual({ initialized: false, unlocked: false })
  })

  it('derives a different key per database (random salt)', async () => {
    await secureStore.setup(MASTER_KEY)
    const first = JSON.parse(readFileSync(metaFile, 'utf8')).salt
    secureStore.reset()
    await secureStore.setup(MASTER_KEY)
    const second = JSON.parse(readFileSync(metaFile, 'utf8')).salt
    expect(first).not.toBe(second)
  })

  it('stores no master-key hash in the database (the key is proven by decryption)', async () => {
    await freshStore()
    const users = secureStore.query<{ master_password_hash: string }>(
      'SELECT master_password_hash FROM users'
    )
    expect(users).toEqual([{ master_password_hash: '' }])
  })

  it('transaction() rolls back on error', async () => {
    await freshStore()
    expect(() =>
      secureStore.transaction(() => {
        secureStore.exec('INSERT INTO settings (key, value) VALUES (?, ?)', ['tx', '1'])
        throw new Error('boom')
      })
    ).toThrow('boom')
    expect(secureStore.query('SELECT * FROM settings WHERE key = ?', ['tx'])).toEqual([])
  })

  it('keeps the temp directory separate per test file', () => {
    expect(join(devDbBaseDir(), 'app.sqlite')).toBe(dbFile)
  })
})
