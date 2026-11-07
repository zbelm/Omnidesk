import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { desc, eq } from 'drizzle-orm'
import type { Db } from '../db'
import { projects } from '../db/schema'
import type { Project } from '@shared/types'
import type { Audit } from './audit'
import { resolveInside } from './pathGuard'

export function createProjects(db: Db, audit: Audit) {
  const byId = (id: string): Project => {
    const p = db.select().from(projects).where(eq(projects.id, id)).get()
    if (!p) throw new Error('Project not found')
    return p
  }
  const assertDir = (dir: string): void => {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error('Project directory does not exist')
  }
  return {
    list(includeArchived = false): Project[] {
      const rows = db.select().from(projects).orderBy(desc(projects.updatedAt)).all()
      return includeArchived ? rows : rows.filter((p) => !p.archived)
    },
    get: byId,
    create(input: { name: string; description?: string; directory: string; instructions?: string }): Project {
      assertDir(input.directory)
      const now = Date.now()
      const row: Project = {
        id: randomUUID(), name: input.name, description: input.description ?? '', directory: input.directory,
        instructions: input.instructions ?? '', archived: false, createdAt: now, updatedAt: now
      }
      db.insert(projects).values(row).run()
      audit.log('user', 'project.create', `${row.name} -> ${row.directory}`)
      return row
    },
    update(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'instructions' | 'directory'>>): Project {
      byId(id)
      if (patch.directory) assertDir(patch.directory)
      db.update(projects).set({ ...patch, updatedAt: Date.now() }).where(eq(projects.id, id)).run()
      audit.log('user', 'project.update', id)
      return byId(id)
    },
    archive(id: string, archived: boolean): Project {
      byId(id)
      db.update(projects).set({ archived, updatedAt: Date.now() }).where(eq(projects.id, id)).run()
      audit.log('user', archived ? 'project.archive' : 'project.unarchive', id)
      return byId(id)
    },
    /** Deletes only the OmniDesk record. Files on disk are never touched. */
    delete(id: string, confirmName: string): void {
      const p = byId(id)
      if (confirmName !== p.name) throw new Error('Confirmation name does not match')
      db.delete(projects).where(eq(projects.id, id)).run()
      audit.log('user', 'project.delete', `${p.name} (files on disk untouched)`)
    },
    listFiles(id: string, relPath = ''): { name: string; isDir: boolean; size: number }[] {
      const p = byId(id)
      const dir = resolveInside(p.directory, relPath)
      return readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.name !== '.git' && e.name !== 'node_modules')
        .map((e) => ({ name: e.name, isDir: e.isDirectory(), size: e.isFile() ? statSync(resolveInside(dir, e.name)).size : 0 }))
        .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name))
    }
  }
}
export type ProjectsService = ReturnType<typeof createProjects>
