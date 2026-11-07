import { describe, it, expect } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_LOG_BYTES, createLogger, redact } from '../../src/main/services/logger'

const fresh = () => mkdtempSync(join(tmpdir(), 'omni-log-'))

describe('diagnostic log', () => {
  it('redacts API keys, bearer tokens and key=value secrets', () => {
    const s = redact('failed with sk-ant-api03-ABCDEF123456 and AIzaSyA1234567890abcdef, Authorization: Bearer abc.def-ghi_jkl1234 {"apiKey":"supersecretvalue","x":1} password=hunter2hunter2')
    expect(s).not.toMatch(/ABCDEF123456|AIzaSyA|abc\.def|supersecretvalue|hunter2/)
    expect(s).toContain('[redacted-key]'); expect(s).toContain('"apiKey":"[redacted]"')
    expect(redact('Authorization: Bearer abcdefgh12345678')).not.toContain('abcdefgh')
    expect(redact('plain text with sk- and nothing secret')).toBe('plain text with sk- and nothing secret')
  })

  it('writes one line per entry with level, scope and time; errors carry a short stack', () => {
    const dir = fresh(); const log = createLogger(dir, () => new Date('2026-01-02T03:04:05.000Z'))
    log.info('app', 'started'); log.warn('window', 'slow'); log.error('main', new TypeError('bad thing sk-abcdef123456'))
    const lines = readFileSync(log.file, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe('2026-01-02T03:04:05.000Z INFO [app] started')
    expect(lines[2]).toMatch(/ERROR \[main\] TypeError: bad thing \[redacted-key\] \| /)
    expect(lines[2]).not.toContain('sk-abcdef')
  })

  it('collapses newlines and caps very long messages', () => {
    const dir = fresh(); const log = createLogger(dir)
    log.warn('x', 'a\nb\r\nc ' + 'z'.repeat(10_000))
    const text = readFileSync(log.file, 'utf8')
    expect(text.trim().split('\n')).toHaveLength(1); expect(text.length).toBeLessThan(2200)
  })

  it('stays bounded: past the size limit the file rotates to .1 and keeps only one older copy', () => {
    const dir = fresh(); const log = createLogger(dir)
    writeFileSync(log.file, 'x'.repeat(MAX_LOG_BYTES + 10))
    log.info('a', 'after rotation')
    expect(readFileSync(log.file + '.1', 'utf8').length).toBe(MAX_LOG_BYTES + 10)
    expect(readFileSync(log.file, 'utf8')).toContain('after rotation')
    writeFileSync(log.file, 'y'.repeat(MAX_LOG_BYTES + 10)); log.info('a', 'again')
    expect(readFileSync(log.file + '.1', 'utf8')[0]).toBe('y')           // the older copy is replaced, never accumulated
    expect(existsSync(log.file + '.2')).toBe(false)
  })

  it('never throws, even when the folder cannot be written', () => {
    const log = createLogger(join(fresh(), 'a-file-not-a-folder\0bad'))
    expect(() => { log.info('a', 'b'); log.error('a', new Error('x')); log.error('a', 'plain string') }).not.toThrow()
  })
})
