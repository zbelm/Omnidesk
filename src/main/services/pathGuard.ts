import { realpathSync } from 'node:fs'
import { resolve, sep, isAbsolute } from 'node:path'

/**
 * Resolves `rel` inside `root` and guarantees (after symlink resolution) that the
 * result stays within `root`. Throws otherwise.
 */
export function resolveInside(root: string, rel = ''): string {
  if (rel !== '' && isAbsolute(rel)) throw new Error('Absolute paths are not allowed')
  const realRoot = realpathSync(root)
  const target = resolve(realRoot, rel)
  let real: string
  try { real = realpathSync(target) } catch { real = target }
  const normRoot = realRoot.endsWith(sep) ? realRoot : realRoot + sep
  if (real !== realRoot && !real.toLowerCase().startsWith(normRoot.toLowerCase())) {
    throw new Error('Path escapes the project directory')
  }
  return real
}
