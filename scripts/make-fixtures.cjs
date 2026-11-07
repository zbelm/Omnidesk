// Derives small, sanitized test fixtures from real CLI output captured during development.
// Usage: node scripts/make-fixtures.cjs <probe-dir>   (reads claude.jsonl and codex.jsonl)
const fs = require('node:fs')
const path = require('node:path')
const dir = process.argv[2]
const out = path.join(__dirname, '..', 'tests', 'fixtures')
fs.mkdirSync(out, { recursive: true })

const claude = fs.readFileSync(path.join(dir, 'claude.jsonl'), 'utf8').split(/\r?\n/).filter((l) => l.startsWith('{'))
const kept = []
let noise = 0
for (const l of claude) {
  const j = JSON.parse(l)
  if (j.type === 'system' && j.subtype === 'init') {
    // Drop machine-specific data (tool/plugin/connector lists, paths).
    kept.push(JSON.stringify({ type: 'system', subtype: 'init', session_id: j.session_id, model: j.model, cwd: '<cwd>', tools: ['Read', 'Grep'], permissionMode: j.permissionMode }))
  } else if (j.type === 'system' && noise < 3) {
    noise++
    kept.push(JSON.stringify({ type: 'system', subtype: j.subtype, hook_name: 'SessionStart:startup', output: '<redacted>', session_id: j.session_id }))
  } else if (j.type === 'assistant' || j.type === 'result' || j.type === 'rate_limit_event') {
    if (j.type === 'assistant') { delete j.request_id; if (j.message) { delete j.message.id } }
    if (j.type === 'result') { delete j.modelUsage }
    kept.push(JSON.stringify(j))
  }
}
fs.writeFileSync(path.join(out, 'claude-real.jsonl'), kept.join('\n') + '\n')

const codex = fs.readFileSync(path.join(dir, 'codex.jsonl'), 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.startsWith('{'))
fs.writeFileSync(path.join(out, 'codex-real-error.jsonl'), codex.join('\n') + '\n')
console.log('claude lines', kept.length, 'codex lines', codex.length)
