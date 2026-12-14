import { readFileSync } from 'fs'
import type Database from 'better-sqlite3-multiple-ciphers'
import { runMigrations } from './schema'
import { deriveKey, openEncrypted, parseMeta } from './db-crypto'

/** Open an existing encrypted database outside Electron (seed CLI). */
export const openDatabaseFile = async (
  masterKey: string,
  filePath: string,
  metaPath: string
): Promise<Database.Database> => {
  if (!masterKey) throw new Error('Master key is required')
  // Same metadata parser and KDF params as the app — v1 and v2 auth.json both work.
  const meta = parseMeta(JSON.parse(readFileSync(metaPath, 'utf8')))
  const key = await deriveKey(masterKey, meta)
  const conn = openEncrypted(filePath, key, { create: false })
  try {
    runMigrations(conn)
  } catch (err) {
    conn.close()
    throw err
  }
  return conn
}
