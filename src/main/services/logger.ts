import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * A small diagnostic log for crashes and unexpected errors (not the audit log, which records user actions).
 * It never records prompts, answers, file contents or keys: callers pass short messages, and everything is run through `redact` anyway.
 */
export const MAX_LOG_BYTES = 1_000_000
const MAX_LINE = 2000

const PATTERNS: [RegExp, string][] = [
  [/\b(sk-[A-Za-z0-9_-]{6,}|AIza[0-9A-Za-z_-]{10,})\b/g, '[redacted-key]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]'],
  [/((?:api[_-]?key|token|secret|password|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]{6,}/gi, '$1[redacted]']
]
export function redact(s: string): string {
  let out = s
  for (const [re, to] of PATTERNS) out = out.replace(re, to)
  return out
}

export type Logger = ReturnType<typeof createLogger>

export function createLogger(dir: string, now: () => Date = () => new Date()) {
  const file = join(dir, 'omnidesk.log')
  let ready = false
  function write(level: 'INFO' | 'WARN' | 'ERROR', scope: string, message: string): void {
    try {
      if (!ready) { mkdirSync(dir, { recursive: true }); ready = true }
      try { if (statSync(file).size > MAX_LOG_BYTES) renameSync(file, file + '.1') } catch { /* no file yet */ }   // keeps one previous file, so the log stays bounded
      appendFileSync(file, `${now().toISOString()} ${level} [${scope}] ${redact(message).replace(/\s+/g, ' ').slice(0, MAX_LINE)}\n`, 'utf8')
    } catch { /* logging must never be the thing that crashes the app */ }
  }
  const describe = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}${e.stack ? ' | ' + e.stack.split('\n').slice(1, 4).join(' <- ').replace(/\s+/g, ' ') : ''}` : String(e))
  return {
    file, dir,
    info: (scope: string, message: string) => write('INFO', scope, message),
    warn: (scope: string, message: string) => write('WARN', scope, message),
    error: (scope: string, e: unknown) => write('ERROR', scope, describe(e))
  }
}
