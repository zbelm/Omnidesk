// Verifies the prebuilt PTY works in Electron's runtime: run with ELECTRON_RUN_AS_NODE=1 electron scripts/pty-probe.cjs
const pty = require('@lydell/node-pty')
let out = ''
const p = pty.spawn('cmd.exe', ['/d', '/c', 'echo PTY_OK && echo second line'], { name: 'xterm-256color', cols: 80, rows: 24, cwd: process.cwd(), env: process.env })
p.onData((d) => { out += d })
p.onExit(({ exitCode }) => {
  console.log(JSON.stringify({ electron: process.versions.electron, exitCode, sawOk: out.includes('PTY_OK'), sample: out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim().slice(0, 80) }))
  // resize + kill path
  const q = pty.spawn('cmd.exe', ['/d', '/k'], { cols: 80, rows: 24, cwd: process.cwd(), env: process.env })
  q.resize(120, 30)
  setTimeout(() => { q.kill(); console.log('killed ok') }, 300)
  q.onExit(() => process.exit(0))
})
