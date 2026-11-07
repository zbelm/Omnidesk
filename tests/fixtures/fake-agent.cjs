// A stand-in coding agent for tests. Speaks Claude Code's stream-json dialect (headless) or echoes lines (interactive).
// Behaviour is driven by keywords in the prompt (read from stdin, like the real CLIs).
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const argv = process.argv.slice(2)
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const SESSION = 'fake-session-1'
// An unresolved promise does NOT keep Node alive: with nothing else pending the process silently exits with code 0 once stdin has ended.
// A "hanging" agent therefore needs a real handle, or it can vanish before a test cancels it.
const hang = () => setInterval(() => {}, 1000)

if (argv.includes('--version')) { console.log('9.9.9 (fake agent)'); process.exit(0) }

if (!argv.includes('-p')) {
  // interactive mode
  process.stdout.write('fake agent ready\r\n')
  const rl = require('node:readline').createInterface({ input: process.stdin })
  rl.on('line', (l) => { if (l.trim() === 'exit') process.exit(0); process.stdout.write(`you said: ${l}\r\n`) })
  return
}

let prompt = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => { prompt += d })
process.stdin.on('end', async () => {
  emit({ type: 'system', subtype: 'init', session_id: SESSION, model: 'fake-model', cwd: process.cwd() })
  emit({ type: 'system', subtype: 'hook_started', hook_name: 'noise' })
  if (prompt.includes('NOISE')) process.stdout.write('this is not json\n')
  const text = (t) => emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: t }] }, session_id: SESSION })
  const done = (result = 'done') => emit({ type: 'result', subtype: 'success', is_error: false, result, total_cost_usd: 0.01, duration_ms: 5, session_id: SESSION, usage: { input_tokens: 7, output_tokens: 3 } })

  if (prompt.includes('FAILHARD')) { process.stderr.write('boom: something broke\n'); process.exit(3) }
  if (prompt.includes('RESULTERR')) return emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'it went wrong', session_id: SESSION }), process.exit(1)
  if (prompt.includes('ARGS')) text('ARGS=' + JSON.stringify(argv))
  else text('echo: ' + prompt)
  text('cwd=' + process.cwd())
  // WRITEFILE:<relative path>:<content without spaces>   (repeatable)
  for (const m of prompt.matchAll(/WRITEFILE:([^:\s]+):(\S*)/g)) {
    const target = path.join(process.cwd(), m[1])
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, m[2].replace(/~/g, '\n'))
  }
  // DELETEFILE:<relative path>
  for (const m of prompt.matchAll(/DELETEFILE:(\S+)/g)) fs.rmSync(path.join(process.cwd(), m[1]), { force: true })
  // CATFILE:<relative path> reports what this agent can actually see in its working folder
  for (const m of prompt.matchAll(/CATFILE:(\S+)/g)) {
    const p = path.join(process.cwd(), m[1])
    text('CAT[' + m[1] + ']=' + (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') : '<missing>'))
  }
  if (prompt.includes('TOOL')) {
    emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.txt' } }] }, session_id: SESSION })
    emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'file contents', is_error: false }] }, session_id: SESSION })
  }
  if (prompt.includes('WRITE ') || prompt.endsWith('WRITE')) fs.writeFileSync(path.join(process.cwd(), 'agent-output.txt'), 'written by fake agent')
  if (prompt.includes('DENIED')) emit({ type: 'result', subtype: 'success', is_error: false, result: 'done', permission_denials: [{ tool_name: 'Bash' }, { tool_name: 'Bash' }], session_id: SESSION })
  else if (prompt.includes('CHILD')) {
    const c = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
    text('CHILDPID=' + c.pid)
    hang() // hang so the test can cancel us and verify the child dies too
    await new Promise(() => {})
  } else if (prompt.includes('SLEEP')) { hang(); await new Promise(() => {}) }
  else if (prompt.includes('ECHORESULT')) done('ECHOED[' + prompt + ']')
  else done()
})
