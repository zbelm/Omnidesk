import { describe, it, expect } from 'vitest'
import { resolve } from 'node:path'
import { openDb, type Db } from '../../src/main/db'

const raw = (d: Db) => (d as unknown as { $client: { prepare(sql: string): { all(...a: unknown[]): any[]; run(...a: unknown[]): unknown } } }).$client
const plan = (db: Db, sql: string) => raw(db).prepare('EXPLAIN QUERY PLAN ' + sql).all().map((r) => String(r.detail)).join(' | ')

describe('database indexes', () => {
  const db = openDb(':memory:', resolve(__dirname, '../../drizzle'))

  it('the hot lookups use an index instead of scanning the table', () => {
    const hot: [string, string][] = [
      ['messages by conversation', "select * from messages where conversation_id = 'x' order by created_at"],
      ['comparison results by comparison', "select * from comparison_results where comparison_id = 'x' order by position"],
      ['agent events by session', "select * from agent_events where session_id = 'x'"],
      ['run steps by run', "select * from run_steps where run_id = 'x'"],
      ['workflow events by run', "select * from workflow_events where run_id = 'x'"],
      ['workflow steps by workflow', "select * from workflow_steps where workflow_id = 'x'"],
      ['file versions of a file', "select * from file_versions where project_id = 'x' and path = 'a.txt'"],
      ['artifacts by project', "select * from artifacts where project_id = 'x'"],
      ['conversations newest first', 'select * from conversations order by updated_at desc'],
      ['comparisons newest first', 'select * from comparisons order by created_at desc']
    ]
    for (const [name, sql] of hot) expect(plan(db, sql), name).toMatch(/USING (COVERING )?INDEX/)
  })

  it('deleting a parent row does not scan its (potentially huge) child tables', () => {
    // SQLite checks foreign keys by looking children up through their FK columns, so each one needs an index.
    for (const t of ['messages', 'comparison_results', 'agent_events', 'run_steps', 'workflow_events', 'workflow_steps', 'file_versions', 'artifacts', 'conversations', 'comparisons', 'workflow_runs', 'agent_sessions']) {
      const fks = raw(db).prepare(`PRAGMA foreign_key_list(${t})`).all() as { from: string }[]
      const indexed = new Set<string>()
      for (const ix of raw(db).prepare(`PRAGMA index_list(${t})`).all() as { name: string }[]) {
        const first = (raw(db).prepare(`PRAGMA index_info(${ix.name})`).all() as { seqno: number; name: string }[]).find((c) => c.seqno === 0)
        if (first) indexed.add(first.name)
      }
      for (const fk of fks) expect(indexed.has(fk.from), `${t}.${fk.from} needs an index`).toBe(true)
    }
  })

  it('a conversation with many messages deletes quickly and takes only its own messages with it', () => {
    const d = raw(db)
    const now = Date.now()
    d.prepare("insert into conversations (id,title,provider,model,system_prompt,pinned,created_at,updated_at) values ('c1','a','openai','m','',0,?,?)").run(now, now)
    d.prepare("insert into conversations (id,title,provider,model,system_prompt,pinned,created_at,updated_at) values ('c2','b','openai','m','',0,?,?)").run(now, now)
    const ins = d.prepare("insert into messages (id,conversation_id,role,content,attachments,status,created_at) values (?,?,?,?,?,?,?)")
    ;(db as unknown as { $client: { transaction(f: () => void): () => void } }).$client.transaction(() => {
      for (let i = 0; i < 20_000; i++) ins.run(`m${i}`, i % 10 === 0 ? 'c2' : 'c1', 'user', 'x', '[]', 'complete', i)
    })()
    const t0 = Date.now()
    d.prepare("delete from conversations where id = 'c1'").run()
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(d.prepare("select count(*) as n from messages").all()[0].n).toBe(2000)
  })
})
