// better-sqlite3 is compiled for Electron's ABI, so run vitest inside Electron's Node runtime.
const { spawnSync } = require('node:child_process')
const electron = require('electron')
const vitest = require('node:path').join(__dirname, '..', 'node_modules', 'vitest', 'vitest.mjs')
const r = spawnSync(electron, [vitest, 'run', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
})
process.exit(r.status ?? 1)
