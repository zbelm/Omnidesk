import { MAX_ATTACHMENTS, MAX_IMAGE_BASE64, MAX_TEXT_CHARS } from '@shared/chat'
import type { OutgoingAttachment } from '@/store/chat'

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const TEXT_EXT = /\.(txt|md|markdown|json|ya?ml|toml|csv|tsv|log|xml|html?|css|scss|js|jsx|mjs|cjs|ts|tsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|ps1|bat|sql|ini|env|gitignore)$/i

/** Reads picked/dropped files into attachments, enforcing the same limits as the main process. `error` is the last problem found, if any. */
export async function readAttachments(existing: OutgoingAttachment[], files: FileList | File[]): Promise<{ next: OutgoingAttachment[]; error: string }> {
  let error = ''
  const next = [...existing]
  for (const f of Array.from(files)) {
    if (next.length >= MAX_ATTACHMENTS) { error = `At most ${MAX_ATTACHMENTS} attachments per message.`; break }
    if (IMAGE_TYPES.includes(f.type)) {
      const data = await readBase64(f)
      if (data.length > MAX_IMAGE_BASE64) { error = `${f.name} is larger than 5 MB.`; continue }
      next.push({ kind: 'image', name: f.name, mime: f.type as 'image/png', data })
    } else if (f.type.startsWith('text/') || TEXT_EXT.test(f.name)) {
      const data = await f.text()
      if (data.length > MAX_TEXT_CHARS) { error = `${f.name} is too long (limit ${MAX_TEXT_CHARS.toLocaleString()} characters).`; continue }
      next.push({ kind: 'text', name: f.name, mime: f.type || 'text/plain', data })
    } else error = `${f.name}: unsupported type. Attach images (png, jpg, webp, gif) or text/code files.`
  }
  return { next, error }
}

function readBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.onerror = () => reject(r.error ?? new Error('Could not read file'))
    r.readAsDataURL(f)
  })
}
