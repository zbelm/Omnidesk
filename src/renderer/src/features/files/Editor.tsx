import { useEffect, useRef } from 'react'
import { EditorView, basicSetup } from 'codemirror'
import { EditorState, Compartment, type Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { json } from '@codemirror/lang-json'
import { javascript } from '@codemirror/lang-javascript'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'

function languageFor(path: string): Extension[] {
  const ext = path.toLowerCase().split('.').pop() ?? ''
  if (ext === 'md' || ext === 'markdown') return [markdown()]
  if (ext === 'json' || ext === 'jsonc') return [json()]
  if (['js', 'mjs', 'cjs'].includes(ext)) return [javascript()]
  if (['jsx'].includes(ext)) return [javascript({ jsx: true })]
  if (ext === 'ts') return [javascript({ typescript: true })]
  if (ext === 'tsx') return [javascript({ typescript: true, jsx: true })]
  if (ext === 'html' || ext === 'htm' || ext === 'vue' || ext === 'svelte') return [html()]
  if (ext === 'css' || ext === 'scss') return [css()]
  return []
}

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'var(--bg)', color: 'var(--fg)', fontSize: '12.5px' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.6' },
  '.cm-content': { caretColor: 'var(--accent)' },
  '.cm-gutters': { backgroundColor: 'var(--panel)', color: 'var(--faint)', border: 'none', borderRight: '1px solid var(--line)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--raised) 60%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--raised)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--accent) 30%, transparent) !important' }
})

/** A real code editor (CodeMirror 6). Remounted per file via `key`, so undo history never leaks between files. */
export function Editor({ path, value, readOnly, onChange, onSave }: { path: string; value: string; readOnly?: boolean; onChange?: (v: string) => void; onSave?: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const cb = useRef({ onChange, onSave })
  cb.current = { onChange, onSave }
  const ro = useRef(new Compartment())
  const syncing = useRef(false) // true while WE replace the document (reload/restore): that is not a user edit

  useEffect(() => {
    if (!host.current) return
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup, theme, ...languageFor(path), EditorView.lineWrapping,
          ro.current.of([EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly)]),
          keymap.of([{ key: 'Mod-s', run: () => { cb.current.onSave?.(); return true } }]),
          EditorView.updateListener.of((u) => { if (u.docChanged && !syncing.current) cb.current.onChange?.(u.state.doc.toString()) })
        ]
      })
    })
    view.current = v
    return () => { v.destroy(); view.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

  // External updates (reload from disk, restore a version) replace the document without recreating the editor.
  useEffect(() => {
    const v = view.current
    if (v && v.state.doc.toString() !== value) {
      syncing.current = true
      try { v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } }) } finally { syncing.current = false }
    }
  }, [value])
  useEffect(() => { view.current?.dispatch({ effects: ro.current.reconfigure([EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly)]) }) }, [readOnly])

  return <div ref={host} data-testid="editor" className="h-full min-h-0 overflow-hidden" />
}
