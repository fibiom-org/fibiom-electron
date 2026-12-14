import {
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
  openSync,
  writeSync,
  closeSync
} from 'node:fs'
import Database from 'better-sqlite3-multiple-ciphers'
import { beforeEach, describe, expect, it } from 'vitest'
import { devDbFilePath, devDbMetaFilePath } from './db-path'
import * as secureStore from './secure-store'
import { LEGACY_KDF, deriveKey, newSalt, parseMeta } from './db-crypto'
import { runMigrations } from './schema'
import { openDatabaseFile } from './db-open'
import { MASTER_KEY } from '../test/helpers'

const dbFile = devDbFilePath()
const metaFile = devDbMetaFilePath()

/** Re-create a database exactly the way the pre-remediation code did. */
const createLegacyDatabase = async (masterKey: string): Promise<void> => {
  const salt = newSalt().toString('hex')
  const key = await deriveKey(masterKey, { kdf: LEGACY_KDF, salt })
  const conn = new Database(dbFile)
  conn.pragma(`key="x'${key.toString('hex')}'"`) // no cipher pragma: library default
  conn.pragma('foreign_keys = ON')
  // schema as of user_version 6, with the old Argon2id hash in users
  runMigrations(conn)
  conn.pragma('user_version = 6')
  conn.prepare('DELETE FROM users').run()
  conn
    .prepare('INSERT INTO users (master_password_hash) VALUES (?)')
    .run('$argon2id$v=19$m=19456,t=2,p=1$legacyhash')
  conn.prepare("INSERT INTO settings (key, value) VALUES ('legacy', 'kept')").run()
  conn.close()
  writeFileSync(
    metaFile,
    JSON.stringify({ salt, kdf: 'argon2id', createdAt: '2026-07-22T04:59:03.439Z' }, null, 2)
  )
}

describe('unlock error classification', () => {
  beforeEach(() => secureStore.reset())

  it('a corrupted database is DATABASE_CORRUPTED, not a wrong key', async () => {
    await secureStore.setup(MASTER_KEY)
    secureStore.lock()
    // Overwrite the first page (header + schema) with garbage.
    const fd = openSync(dbFile, 'r+')
    writeSync(fd, Buffer.alloc(4096, 0x41), 0, 4096, 0)
    closeSync(fd)

    await expect(secureStore.unlock(MASTER_KEY)).resolves.toEqual({
      success: false,
      reason: 'DATABASE_CORRUPTED'
    })
    expect(secureStore.status().unlocked).toBe(false)
  })

  it('a truncated database is DATABASE_CORRUPTED', async () => {
    await secureStore.setup(MASTER_KEY)
    secureStore.lock()
    truncateSync(dbFile, 10)
    await expect(secureStore.unlock(MASTER_KEY)).resolves.toEqual({
      success: false,
      reason: 'DATABASE_CORRUPTED'
    })
  })

  it('a wrong key on an intact database is INVALID_KEY', async () => {
    await secureStore.setup(MASTER_KEY)
    secureStore.lock()
    await expect(secureStore.unlock('not the key')).resolves.toEqual({
      success: false,
      reason: 'INVALID_KEY'
    })
  })

  it('a missing database file is DATABASE_MISSING, and setup will not overwrite the salt', async () => {
    await secureStore.setup(MASTER_KEY)
    secureStore.lock()
    rmSync(dbFile)
    const salt = JSON.parse(readFileSync(metaFile, 'utf8')).salt
    expect(secureStore.status()).toEqual({ initialized: true, unlocked: false })
    await expect(secureStore.unlock(MASTER_KEY)).resolves.toEqual({
      success: false,
      reason: 'DATABASE_MISSING'
    })
    await expect(secureStore.setup('another key')).rejects.toThrow(/already set/)
    expect(JSON.parse(readFileSync(metaFile, 'utf8')).salt).toBe(salt)
  })

  it('a missing auth.json next to the database is METADATA_CORRUPTED, not "not set up"', async () => {
    await secureStore.setup(MASTER_KEY)
    secureStore.lock()
    rmSync(metaFile)
    expect(secureStore.status()).toEqual({ initialized: true, unlocked: false })
    await expect(secureStore.unlock(MASTER_KEY)).resolves.toEqual({
      success: false,
      reason: 'METADATA_CORRUPTED'
    })
    await expect(secureStore.setup(MASTER_KEY)).rejects.toThrow(/already set/)
  })

  it('an unreadable auth.json is METADATA_CORRUPTED and still counts as initialized', async () => {
    await secureStore.setup(MASTER_KEY)
    secureStore.lock()
    writeFileSync(metaFile, '{ not json')
    expect(secureStore.status()).toEqual({ initialized: true, unlocked: false })
    await expect(secureStore.unlock(MASTER_KEY)).resolves.toEqual({
      success: false,
      reason: 'METADATA_CORRUPTED'
    })
    // ...and setup refuses to overwrite the existing database.
    await expect(secureStore.setup(MASTER_KEY)).rejects.toThrow(/already set/)
  })

  it('a failed unlock keeps a previously open store locked afterwards', async () => {
    await secureStore.setup(MASTER_KEY)
    await expect(secureStore.unlock('nope')).resolves.toMatchObject({ success: false })
    expect(secureStore.status().unlocked).toBe(true) // key check rejects before touching the open DB
    secureStore.lock()
    truncateSync(dbFile, 10)
    await secureStore.unlock(MASTER_KEY)
    expect(secureStore.status().unlocked).toBe(false)
    expect(() => secureStore.query('SELECT 1')).toThrow(/locked/)
  })
})

describe('database cipher (actual behaviour, real files)', () => {
  beforeEach(() => secureStore.reset())

  it('uses ChaCha20 (sqleet), not SQLCipher', async () => {
    await secureStore.setup(MASTER_KEY)
    expect(secureStore.connection().pragma('cipher', { simple: true })).toBe('chacha20')
    secureStore.lock()

    const meta = parseMeta(JSON.parse(readFileSync(metaFile, 'utf8')))
    const key = (await deriveKey(MASTER_KEY, meta)).toString('hex')

    const asSqlcipher = new Database(dbFile)
    asSqlcipher.pragma("cipher='sqlcipher'")
    asSqlcipher.pragma(`key="x'${key}'"`)
    expect(() => asSqlcipher.prepare('SELECT count(*) FROM sqlite_master').get()).toThrow(
      /not a database/
    )
    asSqlcipher.close()

    const asChacha = new Database(dbFile)
    asChacha.pragma("cipher='chacha20'")
    asChacha.pragma(`key="x'${key}'"`)
    expect(asChacha.prepare('SELECT count(*) AS n FROM sqlite_master').get()).toMatchObject({
      n: expect.any(Number)
    })
    asChacha.close()
  })
})

describe('legacy auth.json (format v1) compatibility', () => {
  beforeEach(() => secureStore.reset())

  it('parses the v1 format with the original Argon2id parameters', () => {
    const meta = parseMeta({
      salt: 'ba576fbdcc5eee5a0900fedd71eebdae',
      kdf: 'argon2id',
      createdAt: '2026-07-22T04:59:03.439Z'
    })
    expect(meta).toMatchObject({ formatVersion: 1, kdf: LEGACY_KDF, cipher: 'chacha20' })
    expect(meta.keyCheck).toBeUndefined()
  })

  it('rejects unknown formats instead of guessing parameters', () => {
    expect(() => parseMeta({ salt: 'zz', kdf: 'argon2id' })).toThrow()
    expect(() =>
      parseMeta({ formatVersion: 99, salt: 'ba576fbdcc5eee5a0900fedd71eebdae' })
    ).toThrow(/version/)
    expect(() => parseMeta({ salt: 'ba576fbdcc5eee5a0900fedd71eebdae', kdf: 'scrypt' })).toThrow()
  })

  it('unlocks a database created by the old code, keeps its data and upgrades metadata', async () => {
    await createLegacyDatabase(MASTER_KEY)
    const legacySalt = JSON.parse(readFileSync(metaFile, 'utf8')).salt

    await expect(secureStore.unlock(MASTER_KEY)).resolves.toEqual({ success: true })
    expect(secureStore.query('SELECT value FROM settings WHERE key = ?', ['legacy'])).toEqual([
      { value: 'kept' }
    ])
    // V7 cleared the redundant hash but kept the user row (projects FK).
    expect(secureStore.query('SELECT master_password_hash FROM users')).toEqual([
      { master_password_hash: '' }
    ])

    const upgraded = JSON.parse(readFileSync(metaFile, 'utf8'))
    expect(upgraded).toMatchObject({ formatVersion: 2, salt: legacySalt, kdf: LEGACY_KDF })
    expect(upgraded.keyCheck).toMatch(/^[0-9a-f]{64}$/)

    secureStore.lock()
    await expect(secureStore.unlock(MASTER_KEY)).resolves.toEqual({ success: true })
  })

  it('without a key check, a wrong key is reported honestly as ambiguous', async () => {
    await createLegacyDatabase(MASTER_KEY)
    await expect(secureStore.unlock('wrong')).resolves.toEqual({
      success: false,
      reason: 'INVALID_KEY_OR_CORRUPTED'
    })
    expect(secureStore.status().unlocked).toBe(false)
  })

  it('the seed CLI opener reads both v1 and v2 metadata', async () => {
    await createLegacyDatabase(MASTER_KEY)
    const v1 = await openDatabaseFile(MASTER_KEY, dbFile, metaFile)
    v1.close()
    await secureStore.unlock(MASTER_KEY) // upgrades to v2
    secureStore.lock()
    const v2 = await openDatabaseFile(MASTER_KEY, dbFile, metaFile)
    v2.close()
    await expect(openDatabaseFile('wrong', dbFile, metaFile)).rejects.toThrow()
  })
})

describe('demo seeding', () => {
  beforeEach(() => secureStore.reset())

  const projectNames = (): string[] =>
    secureStore.query<{ name: string }>('SELECT name FROM projects ORDER BY id').map((r) => r.name)

  it('seeds once on setup and never again on unlock, even after the demo project is renamed', async () => {
    await secureStore.setup(MASTER_KEY)
    const initial = projectNames()
    expect(initial).toContain('Acme Labs')

    secureStore.exec("UPDATE projects SET name = 'My Company' WHERE name = 'Acme Labs'")
    secureStore.lock()
    await secureStore.unlock(MASTER_KEY)
    secureStore.lock()
    await secureStore.unlock(MASTER_KEY)

    const after = projectNames()
    expect(after).toHaveLength(initial.length)
    expect(after).not.toContain('Acme Labs')
  })
})
