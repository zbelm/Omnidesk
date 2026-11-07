import { eq } from 'drizzle-orm'
import type { Db } from '../db'
import { secrets } from '../db/schema'

/** Abstraction over Electron safeStorage so it can be faked in tests. */
export interface Cipher {
  isAvailable(): boolean
  encrypt(plain: string): Buffer
  decrypt(data: Buffer): string
}

export function createSecrets(db: Db, cipher: Cipher) {
  return {
    available: () => cipher.isAvailable(),
    set(name: string, value: string): void {
      if (!cipher.isAvailable()) throw new Error('OS-backed encryption is unavailable; refusing to store secret in plaintext.')
      const ciphertext = cipher.encrypt(value)
      const now = Date.now()
      const existing = db.select().from(secrets).where(eq(secrets.name, name)).get()
      if (existing) db.update(secrets).set({ ciphertext, updatedAt: now }).where(eq(secrets.name, name)).run()
      else db.insert(secrets).values({ name, ciphertext, updatedAt: now }).run()
    },
    has(name: string): boolean {
      return !!db.select().from(secrets).where(eq(secrets.name, name)).get()
    },
    /** Main-process only. Never wire this to IPC. */
    get(name: string): string | null {
      const row = db.select().from(secrets).where(eq(secrets.name, name)).get()
      return row ? cipher.decrypt(row.ciphertext) : null
    },
    delete(name: string): void {
      db.delete(secrets).where(eq(secrets.name, name)).run()
    }
  }
}
export type SecretsService = ReturnType<typeof createSecrets>
