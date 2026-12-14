import { join } from 'path'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'fs'
import type Database from 'better-sqlite3-multiple-ciphers'
import { app } from 'electron'
import { runMigrations } from './schema'
import { devDbBaseDir, devDbFilePath, devDbMetaFilePath } from './db-path'
import { seedDemoDataWithConnection } from './seed-demo'
import {
  type AuthMeta,
  META_FORMAT_VERSION,
  MetaFormatError,
  computeKeyCheck,
  deriveKey,
  hasPlausibleSize,
  keyCheckMatches,
  newMeta,
  newSalt,
  openEncrypted,
  parseMeta,
  writeFileAtomic
} from './db-crypto'

/**
 * Master-key secured SQLite store.
 *
 * The database file is encrypted at rest with ChaCha20-Poly1305 (SQLite3
 * Multiple Ciphers "chacha20"/sqleet scheme, see db-crypto.ts). The raw 256-bit
 * key is derived from the user's master key with Argon2id + a per-database
 * salt. auth.json stores the salt, the KDF parameters and an HMAC key check —
 * never the key or a password hash — so the data is unreadable without the
 * master key and there is no recovery path.
 *
 * Lifecycle: `setup` (first run) → `unlock` (subsequent runs) → `lock` /
 * `reset`. The connection is held in-process; the master key never leaves it.
 */

export interface AuthStatus {
  initialized: boolean
  unlocked: boolean
}

export type UnlockFailureReason =
  | 'INVALID_KEY'
  /** Legacy auth.json without a key check: a wrong key and a damaged first page look identical. */
  | 'INVALID_KEY_OR_CORRUPTED'
  | 'DATABASE_CORRUPTED'
  | 'DATABASE_MISSING'
  | 'NOT_INITIALIZED'
  | 'METADATA_CORRUPTED'
  | 'IO_ERROR'
  | 'INTERNAL_ERROR'

export type UnlockResult = { success: true } | { success: false; reason: UnlockFailureReason }

let db: Database.Database | null = null

function baseDir(): string {
  return app.isPackaged ? app.getPath('userData') : devDbBaseDir()
}

function dbFile(): string {
  return (
    process.env.SQLITE_PATH ?? (app.isPackaged ? join(baseDir(), 'app.sqlite') : devDbFilePath())
  )
}

function metaFile(): string {
  return app.isPackaged ? join(baseDir(), 'auth.json') : devDbMetaFilePath()
}

type MetaRead = { ok: true; meta: AuthMeta } | { ok: false; reason: 'MISSING' | 'CORRUPTED' | 'IO' }

function readMeta(): MetaRead {
  let text: string
  try {
    text = readFileSync(metaFile(), 'utf8')
  } catch (err) {
    return {
      ok: false,
      reason: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'MISSING' : 'IO'
    }
  }
  try {
    return { ok: true, meta: parseMeta(JSON.parse(text)) }
  } catch (err) {
    if (err instanceof SyntaxError || err instanceof MetaFormatError) {
      return { ok: false, reason: 'CORRUPTED' }
    }
    throw err
  }
}

function isInitialized(): boolean {
  // Either file present = initialized. A lone database (auth.json lost) or a
  // lone auth.json (database moved/being restored) must lead to unlock, which
  // reports METADATA_CORRUPTED / DATABASE_MISSING — never to setup, which would
  // overwrite the salt needed to open a restored backup.
  return existsSync(dbFile()) || existsSync(metaFile())
}

function ensureUser(conn: Database.Database): void {
  // projects.user_id is a NOT NULL foreign key, so one user row must exist. It
  // carries no credential: the key is verified by decrypting the database.
  const { n } = conn.prepare('SELECT count(*) AS n FROM users').get() as { n: number }
  if (n === 0) conn.prepare("INSERT INTO users (master_password_hash) VALUES ('')").run()
}

const sqliteCode = (err: unknown): string => {
  const e = err as { code?: unknown }
  return typeof e?.code === 'string' ? e.code : ''
}

const isIoCode = (code: string): boolean =>
  /^SQLITE_(CANTOPEN|IOERR|PERM|READONLY|FULL|BUSY|LOCKED)/.test(code) ||
  ['EACCES', 'EPERM', 'EIO', 'ENOSPC', 'EBUSY'].includes(code)

const fail = (reason: UnlockFailureReason, err?: unknown): UnlockResult => {
  // Technical detail only — never the key or database contents.
  console.error(`[auth] unlock failed: ${reason}${err ? ` (${sqliteCode(err) || 'no code'})` : ''}`)
  return { success: false, reason }
}

export const connection = (): Database.Database => requireDb()

export const transaction = <T>(fn: () => T): T => {
  const conn = requireDb()
  return conn.transaction(fn)()
}

export function status(): AuthStatus {
  return { initialized: isInitialized(), unlocked: db !== null }
}

export async function setup(masterKey: string): Promise<void> {
  if (!masterKey) throw new Error('Master key is required')
  // Never overwrite an existing database or its salt (see isInitialized).
  if (isInitialized()) throw new Error('A master key is already set — reset first')

  mkdirSync(baseDir(), { recursive: true })
  const salt = newSalt()
  const meta = newMeta(salt)
  const key = await deriveKey(masterKey, meta)
  meta.keyCheck = computeKeyCheck(key)

  // Metadata first: a database without its salt could never be opened again.
  writeFileAtomic(metaFile(), JSON.stringify(meta, null, 2))
  let conn: Database.Database | null = null
  try {
    conn = openEncrypted(dbFile(), key, { create: true })
    runMigrations(conn)
    ensureUser(conn)
    // Demo data is created exactly once, on first run — never on unlock.
    seedDemoDataWithConnection(conn)
  } catch (err) {
    conn?.close()
    for (const f of [dbFile(), `${dbFile()}-wal`, `${dbFile()}-shm`, metaFile()]) {
      rmSync(f, { force: true })
    }
    throw err
  }
  db = conn
}

export async function unlock(masterKey: string): Promise<UnlockResult> {
  if (!masterKey) return { success: false, reason: 'INVALID_KEY' }

  const read = readMeta()
  if (!read.ok) {
    if (read.reason === 'MISSING') {
      return fail(existsSync(dbFile()) ? 'METADATA_CORRUPTED' : 'NOT_INITIALIZED')
    }
    return fail(read.reason === 'IO' ? 'IO_ERROR' : 'METADATA_CORRUPTED')
  }
  const { meta } = read
  if (!existsSync(dbFile())) return fail('DATABASE_MISSING')

  let key: Buffer
  try {
    key = await deriveKey(masterKey, meta)
  } catch (err) {
    return fail('INTERNAL_ERROR', err)
  }

  const verified = meta.keyCheck !== undefined
  if (verified && !keyCheckMatches(key, meta.keyCheck!)) return fail('INVALID_KEY')
  if (!hasPlausibleSize(dbFile())) return fail('DATABASE_CORRUPTED')

  lock()
  let conn: Database.Database
  try {
    conn = openEncrypted(dbFile(), key, { create: false })
  } catch (err) {
    const code = sqliteCode(err)
    if (code === 'SQLITE_NOTADB') {
      return fail(verified ? 'DATABASE_CORRUPTED' : 'INVALID_KEY_OR_CORRUPTED', err)
    }
    if (code.startsWith('SQLITE_CORRUPT')) return fail('DATABASE_CORRUPTED', err)
    if (isIoCode(code)) return fail('IO_ERROR', err)
    return fail('INTERNAL_ERROR', err)
  }

  try {
    const check = conn.pragma('quick_check', { simple: true })
    if (check !== 'ok') {
      conn.close()
      return fail('DATABASE_CORRUPTED')
    }
    runMigrations(conn)
    ensureUser(conn)
  } catch (err) {
    conn.close()
    const code = sqliteCode(err)
    if (code.startsWith('SQLITE_CORRUPT') || code === 'SQLITE_NOTADB') {
      return fail('DATABASE_CORRUPTED', err)
    }
    return fail(isIoCode(code) ? 'IO_ERROR' : 'INTERNAL_ERROR', err)
  }

  if (!verified) {
    // Upgrade legacy (v1) metadata: same salt and KDF params (so the same key),
    // plus the key check that makes future failures distinguishable.
    try {
      const upgraded: AuthMeta = {
        ...meta,
        formatVersion: META_FORMAT_VERSION,
        keyCheck: computeKeyCheck(key)
      }
      writeFileAtomic(metaFile(), JSON.stringify(upgraded, null, 2))
    } catch (err) {
      // Non-fatal: the database is open and intact; the upgrade retries next unlock.
      console.error(`[auth] could not upgrade auth metadata (${sqliteCode(err) || 'no code'})`)
    }
  }

  db = conn
  return { success: true }
}

export function lock(): void {
  db?.close()
  db = null
}

export function reset(): void {
  lock()
  for (const f of [dbFile(), `${dbFile()}-wal`, `${dbFile()}-shm`, metaFile()]) {
    rmSync(f, { force: true })
  }
}

function requireDb(): Database.Database {
  if (!db) throw new Error('Database is locked — unlock with the master key first')
  return db
}

// Main-process-only helpers. They are NOT reachable from the renderer: there is
// no IPC channel that forwards SQL.
export function query<T = unknown>(sql: string, params: unknown[] = []): T[] {
  return requireDb()
    .prepare(sql)
    .all(...(params as never[])) as T[]
}

export function exec(sql: string, params: unknown[] = []): void {
  requireDb()
    .prepare(sql)
    .run(...(params as never[]))
}
