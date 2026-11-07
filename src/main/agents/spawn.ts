import { execFile, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path'

export interface SpawnTarget {
  /** Executable actually passed to spawn (never a .cmd/.bat, never via a shell). */
  file: string
  /** Arguments that must come before the agent's own arguments (e.g. the JS entry of an npm shim). */
  prefixArgs: string[]
}

/** Looks up an executable on PATH (Windows: tries PATHEXT). Skips extensionless shell shims. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', '.com'] : ['']
  const dirs = (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter(Boolean)
  const found: string[] = []
  for (const d of dirs) {
    for (const e of exts) {
      const p = join(d, name + e)
      try { if (existsSync(p) && statSync(p).isFile()) found.push(p) } catch { /* unreadable entry */ }
    }
  }
  return found
}

/**
 * Turns an installed agent path into something we can spawn WITHOUT a shell.
 * Node refuses to spawn .cmd files directly (and a shell would let prompt text become commands),
 * so npm's shim is resolved to `node <entry.js>`.
 */
export function resolveSpawnTarget(exePath: string, readFile: (p: string) => string = (p) => readFileSync(p, 'utf8'), nodePath: () => string | null = () => findOnPath('node')[0] ?? null): SpawnTarget {
  const ext = extname(exePath).toLowerCase()
  if (ext === '.exe' || ext === '.com' || ext === '') return { file: exePath, prefixArgs: [] }
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    const node = nodePath()
    if (!node) throw new Error('Node.js was not found on PATH, but this agent is a JavaScript entry point.')
    return { file: node, prefixArgs: [exePath] }
  }
  if (ext === '.cmd' || ext === '.bat') {
    const m = /"%dp0%\\([^"]+\.(?:js|mjs|cjs))"/i.exec(readFile(exePath))
    if (!m) throw new Error(`Cannot launch ${exePath}: it is a batch launcher in an unrecognised format. Point the executable path at the real .exe or .js entry instead.`)
    const node = nodePath()
    if (!node) throw new Error('Node.js was not found on PATH, but this agent is installed as an npm package.')
    return { file: node, prefixArgs: [join(dirname(exePath), m[1])] }
  }
  throw new Error(`Unsupported executable type: ${ext}`)
}

/** Environment handed to agent processes: ours minus anything that would leak OmniDesk internals or change how Node runs. */
export function agentEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue
    if (k.startsWith('OMNIDESK_') || k.startsWith('ELECTRON_') || k === 'NoDefaultCurrentDirectoryInExePath') continue
    env[k] = v
  }
  // Deliberately NOT injected: any API keys stored in OmniDesk. Each CLI uses its own login.
  return { ...env, NO_COLOR: '1', ...extra }
}

/** Kills a process and everything it started (Windows keeps children alive otherwise). */
export function killTree(pid: number): void {
  if (!pid) return
  if (process.platform === 'win32') {
    try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 8000 }) } catch { /* already gone */ }
  } else {
    try { process.kill(-pid, 'SIGKILL') } catch { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } }
  }
}

export interface DetectResult { installed: boolean; path: string | null; version: string | null; error: string | null; source: 'configured' | 'path' | 'none' }

const SEMVER = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/

export function parseVersion(out: string): string | null {
  const m = SEMVER.exec(out)
  return m ? m[0] : null
}

/** Finds the executable (configured path first, else PATH) and asks it for its version. */
export async function detectExecutable(command: string, configuredPath: string | undefined): Promise<DetectResult> {
  let path: string | null = null
  let source: DetectResult['source'] = 'none'
  if (configuredPath) {
    if (!isAbsolute(configuredPath) || !existsSync(configuredPath) || !statSync(configuredPath).isFile()) {
      return { installed: false, path: configuredPath, version: null, error: 'The configured path does not exist or is not a file.', source: 'configured' }
    }
    path = resolve(configuredPath); source = 'configured'
  } else {
    path = findOnPath(command)[0] ?? null
    source = path ? 'path' : 'none'
  }
  if (!path) return { installed: false, path: null, version: null, error: `\`${command}\` was not found on PATH.`, source }
  try {
    const target = resolveSpawnTarget(path)
    const out = await new Promise<string>((res, rej) => {
      execFile(target.file, [...target.prefixArgs, '--version'], { timeout: 15_000, windowsHide: true, env: agentEnv(), maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
        if (err && !stdout) rej(new Error((stderr || err.message).toString().slice(0, 200)))
        else res(String(stdout) + String(stderr))
      })
    })
    return { installed: true, path, version: parseVersion(out), error: null, source }
  } catch (e) {
    return { installed: false, path, version: null, error: (e as Error).message, source }
  }
}
