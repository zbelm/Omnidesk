import { desc } from 'drizzle-orm'
import type { Db } from '../db'
import { auditLogs } from '../db/schema'

export function createAudit(db: Db) {
  return {
    log(actor: string, action: string, detail = ''): void {
      db.insert(auditLogs).values({ at: Date.now(), actor, action, detail }).run()
    },
    list(limit = 100) {
      return db.select().from(auditLogs).orderBy(desc(auditLogs.id)).limit(limit).all()
    }
  }
}
export type Audit = ReturnType<typeof createAudit>
