import { eq } from 'drizzle-orm'
import type { Db } from '../db'
import { settings } from '../db/schema'
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types'
import { settingsSchema } from '@shared/contract'

export function createSettings(db: Db) {
  function get(): AppSettings {
    const rows = db.select().from(settings).all()
    const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS }
    for (const r of rows) {
      try { merged[r.key] = JSON.parse(r.value) } catch { /* corrupt row: keep default */ }
    }
    const parsed = settingsSchema.safeParse(merged)
    return parsed.success ? parsed.data : { ...DEFAULT_SETTINGS }
  }
  function update(patch: Partial<AppSettings>): AppSettings {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue
      const v = JSON.stringify(value)
      const existing = db.select().from(settings).where(eq(settings.key, key)).get()
      if (existing) db.update(settings).set({ value: v }).where(eq(settings.key, key)).run()
      else db.insert(settings).values({ key, value: v }).run()
    }
    return get()
  }
  return { get, update }
}
export type SettingsService = ReturnType<typeof createSettings>
