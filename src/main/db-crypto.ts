import { createHmac, randomBytes, timingSafeEqual } from 'crypto'
import { existsSync, renameSync, statSync, writeFileSync } from 'fs'
import Database from 'better-sqlite3-multiple-ciphers'
import * as argon2 from 'argon2'

/**
 * Key derivation, auth metadata and encrypted-connection primitives shared by
 * the app (secure-store.ts) and the seed CLI (db-open.ts). No Electron imports.
 *
 * Cipher: better-sqlite3-multiple-ciphers 12.10.0 bundles SQLite3 Multiple
 * Ciphers 2.3.4, whose default cipher is `chacha20` (sqleet: ChaCha20-Poly1305,
 * per-page authenticated). It is NOT SQLCipher: a database created by this app
 * does not open with `cipher='sqlcipher'`. Every database ever created by this
 * app used that default, so we pin it explicitly — a future library default
 * change must not silently make existing databases unreadable.
 *
 * The key is passed as a raw 32-byte hex key (`x'…'`), so SQLite3MC skips its
 * own KDF and uses the Argon2id output directly as the ChaCha20 key.
 */

export const DB_CIPHER = 'chacha20'

export interface KdfParams {
  algorithm: 'argon2id'
  /** Argon2 version number (0x13 = 19 = v1.3). */
  version: number
  memoryCost: number
  timeCost: number
  parallelism: number
  hashLength: number
}

/**
 * Parameters used by every auth.json written before metadata was versioned
 * (formatVersion 1). They must never change: they reproduce existing keys.
 */
export const LEGACY_KDF: KdfParams = Object.freeze({
  algorithm: 'argon2id',
  version: 0x13,
  memoryCost: 19456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
  hashLength: 32
})

/** Parameters for newly created databases. Existing databases keep theirs. */
export const CURRENT_KDF: KdfParams = LEGACY_KDF

export const META_FORMAT_VERSION = 2

export interface AuthMeta {
  formatVersion: number
  kdf: KdfParams
  /** hex, 16 bytes */
  salt: string
  cipher: typeof DB_CIPHER
  /** HMAC-SHA256(derivedKey, KEY_CHECK_LABEL) — lets unlock tell a wrong key from a damaged DB. */
  keyCheck?: string
  createdAt: string
}

export class MetaFormatError extends Error {}

const KEY_CHECK_LABEL = 'fibiom:key-check:v1'

const isPositiveInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0

/** Parse auth.json in either the legacy (v1) or the versioned (v2) format. */
export const parseMeta = (raw: unknown): AuthMeta => {
  if (!raw || typeof raw !== 'object') throw new MetaFormatError('auth metadata is not an object')
  const m = raw as Record<string, unknown>
  if (typeof m.salt !== 'string' || !/^[0-9a-f]{32}$/.test(m.salt)) {
    throw new MetaFormatError('auth metadata has no valid salt')
  }
  const createdAt = typeof m.createdAt === 'string' ? m.createdAt : ''

  // v1: { salt, kdf: 'argon2id', createdAt } — params lived only in code.
  if (m.formatVersion === undefined) {
    if (m.kdf !== 'argon2id') throw new MetaFormatError('unsupported legacy kdf')
    return { formatVersion: 1, kdf: { ...LEGACY_KDF }, salt: m.salt, cipher: DB_CIPHER, createdAt }
  }

  if (m.formatVersion !== META_FORMAT_VERSION) {
    throw new MetaFormatError(`unsupported auth metadata version ${String(m.formatVersion)}`)
  }
  const k = m.kdf as Record<string, unknown> | undefined
  if (
    !k ||
    k.algorithm !== 'argon2id' ||
    !isPositiveInt(k.version) ||
    !isPositiveInt(k.memoryCost) ||
    !isPositiveInt(k.timeCost) ||
    !isPositiveInt(k.parallelism) ||
    k.hashLength !== 32
  ) {
    throw new MetaFormatError('invalid kdf parameters')
  }
  if (m.cipher !== DB_CIPHER) throw new MetaFormatError(`unsupported cipher ${String(m.cipher)}`)
  if (
    m.keyCheck !== undefined &&
    (typeof m.keyCheck !== 'string' || !/^[0-9a-f]{64}$/.test(m.keyCheck))
  ) {
    throw new MetaFormatError('invalid key check')
  }
  return {
    formatVersion: META_FORMAT_VERSION,
    kdf: {
      algorithm: 'argon2id',
      version: k.version as number,
      memoryCost: k.memoryCost as number,
      timeCost: k.timeCost as number,
      parallelism: k.parallelism as number,
      hashLength: 32
    },
    salt: m.salt,
    cipher: DB_CIPHER,
    keyCheck: m.keyCheck as string | undefined,
    createdAt
  }
}

/** Metadata for a new database; `keyCheck` is filled in once the key is derived. */
export const newMeta = (salt: Buffer): AuthMeta => ({
  formatVersion: META_FORMAT_VERSION,
  kdf: { ...CURRENT_KDF },
  salt: salt.toString('hex'),
  cipher: DB_CIPHER,
  createdAt: new Date().toISOString()
})

export const newSalt = (): Buffer => randomBytes(16)

export const deriveKey = async (
  masterKey: string,
  meta: Pick<AuthMeta, 'kdf' | 'salt'>
): Promise<Buffer> =>
  argon2.hash(masterKey, {
    type: argon2.argon2id,
    version: meta.kdf.version,
    memoryCost: meta.kdf.memoryCost,
    timeCost: meta.kdf.timeCost,
    parallelism: meta.kdf.parallelism,
    hashLength: meta.kdf.hashLength,
    salt: Buffer.from(meta.salt, 'hex'),
    raw: true
  })

export const computeKeyCheck = (key: Buffer): string =>
  createHmac('sha256', key).update(KEY_CHECK_LABEL).digest('hex')

export const keyCheckMatches = (key: Buffer, expected: string): boolean => {
  const actual = Buffer.from(computeKeyCheck(key), 'hex')
  const want = Buffer.from(expected, 'hex')
  return actual.length === want.length && timingSafeEqual(actual, want)
}

/** Write a file via tmp + rename so a crash never leaves a half-written file. */
export const writeFileAtomic = (path: string, contents: string): void => {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, contents, { mode: 0o600 })
  renameSync(tmp, path)
}

/**
 * Open (or create, when `create`) an encrypted connection. The connection is
 * closed again if any step fails, so callers never leak a half-open handle.
 */
export const openEncrypted = (
  file: string,
  key: Buffer,
  { create }: { create: boolean }
): Database.Database => {
  const conn = new Database(file, { fileMustExist: !create })
  try {
    conn.pragma(`cipher='${DB_CIPHER}'`)
    conn.pragma(`key="x'${key.toString('hex')}'"`)
    conn.pragma('foreign_keys = ON')
    // Forces the first page to be read and authenticated.
    conn.prepare('SELECT count(*) FROM sqlite_master').get()
    return conn
  } catch (err) {
    conn.close()
    throw err
  }
}

/** A sqleet file is a whole number of pages (min 512 bytes). Anything else is damaged. */
export const hasPlausibleSize = (file: string): boolean => {
  if (!existsSync(file)) return false
  const { size } = statSync(file)
  return size >= 512 && size % 512 === 0
}
