import { memo, useEffect, useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy } from 'lucide-react'

interface Token { content: string; color?: string; fontStyle?: number }
type Highlighter = { codeToTokens: (code: string, o: { lang: string; theme: string }) => { tokens: Token[][] }; getLoadedLanguages: () => string[] }
let highlighterPromise: Promise<Highlighter> | null = null

/** Lazy-loaded Shiki using the JS regex engine (no WASM, so it works under our strict CSP). */
function getHighlighter(): Promise<Highlighter> {
  highlighterPromise ??= (async () => {
    const [{ createHighlighter }, { createJavaScriptRegexEngine }] = await Promise.all([import('shiki'), import('shiki/engine/javascript')])
    return (await createHighlighter({
      themes: ['github-dark-default', 'github-light-default'],
      langs: ['typescript', 'tsx', 'javascript', 'jsx', 'json', 'html', 'css', 'bash', 'powershell', 'python', 'markdown', 'yaml', 'sql', 'rust', 'go', 'java', 'csharp', 'cpp', 'diff'],
      engine: createJavaScriptRegexEngine()
    })) as unknown as Highlighter
  })()
  return highlighterPromise
}

const ALIASES: Record<string, string> = { ts: 'typescript', js: 'javascript', sh: 'bash', shell: 'bash', ps1: 'powershell', py: 'python', yml: 'yaml', md: 'markdown', 'c++': 'cpp', 'c#': 'csharp' }

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [lines, setLines] = useState<Token[][] | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let live = true
    const l = ALIASES[lang] ?? lang
    getHighlighter().then((h) => {
      if (!live || !h.getLoadedLanguages().includes(l)) return
      const theme = document.documentElement.dataset.theme === 'light' ? 'github-light-default' : 'github-dark-default'
      setLines(h.codeToTokens(code, { lang: l, theme }).tokens)
    }).catch(() => { /* fall back to plain text */ })
    return () => { live = false }
  }, [code, lang])
  async function copy() {
    await navigator.clipboard.writeText(code)
    setCopied(true); setTimeout(() => setCopied(false), 1200)
  }
  return (
    <div className="group relative my-3 rounded-lg border border-line bg-bg overflow-hidden">
      <div className="flex items-center justify-between px-3 h-7 border-b border-line text-[11px] text-faint font-mono">
        <span>{lang || 'text'}</span>
        <button onClick={copy} className="flex items-center gap-1 hover:text-fg cursor-pointer" aria-label="Copy code">
          {copied ? <><Check size={12} />Copied</> : <><Copy size={12} />Copy</>}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-[12px] leading-relaxed font-mono">
        {lines
          ? lines.map((line, i) => (
              <div key={i}>{line.length === 0 ? '​' : line.map((t, j) => <span key={j} style={{ color: t.color, fontStyle: t.fontStyle && t.fontStyle & 1 ? 'italic' : undefined, fontWeight: t.fontStyle && t.fontStyle & 2 ? 600 : undefined }}>{t.content}</span>)}</div>
            ))
          : code}
      </pre>
    </div>
  )
}

export const Markdown = memo(function Markdown({ children }: { children: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code({ className, children: c }) {
            const text = String(c).replace(/\n$/, '')
            const m = /language-([\w+#-]+)/.exec(className ?? '')
            if (!m && !text.includes('\n')) return <code className="rounded bg-raised px-1 py-0.5 font-mono text-[12px]">{c}</code>
            return <CodeBlock code={text} lang={m?.[1] ?? ''} />
          },
          pre: ({ children: c }: { children?: ReactNode }) => <>{c}</>,
          a: ({ href, children: c }) => <a href={href} target="_blank" rel="noreferrer noopener" className="text-accent underline underline-offset-2">{c}</a>
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  )
})
