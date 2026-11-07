import { useEffect, useState } from 'react'
import { KeyRound, ShieldCheck } from 'lucide-react'
import { useApp } from '@/store/app'
import { call, errMsg } from '@/lib/api'
import { cn } from '@/lib/cn'
import { Badge, Button, Field, Input } from '@/components/ui'
import type { ProviderId, ThemeSetting, WorkspaceId } from '@shared/types'
import type { ProviderStatus } from '@/store/chat'
import type { NativePlatformId } from '@shared/native'
import { useAgents, type AgentDetect } from '@/store/agents'

const TABS = ['General', 'Providers', 'Native platforms', 'Agents', 'Security'] as const
type Tab = (typeof TABS)[number]

const PROVIDER_LABEL: Record<ProviderId, string> = { anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Google Gemini' }

export function SettingsView() {
  const [tab, setTab] = useState<Tab>('General')
  return (
    <div className="h-full flex">
      <div className="w-[200px] shrink-0 border-r border-line p-2 space-y-0.5">
        {TABS.map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={cn('w-full text-left h-8 px-2.5 rounded-md cursor-pointer', tab === t ? 'bg-raised text-fg' : 'text-muted hover:text-fg hover:bg-raised/60')}>{t}</button>
        ))}
        <p className="px-2.5 pt-4 text-[11px] text-faint">Native platforms, agents and workspace settings arrive with their phases.</p>
      </div>
      <div className="flex-1 overflow-y-auto"><div className="max-w-2xl p-6 space-y-6">
        {tab === 'General' && <General />}
        {tab === 'Providers' && <Providers />}
        {tab === 'Native platforms' && <NativePlatforms />}
        {tab === 'Agents' && <AgentSettings />}
        {tab === 'Security' && <Security />}
      </div></div>
    </div>
  )
}

const selectCls = 'h-8 w-full rounded-md bg-bg border border-line px-2 text-[13px] outline-none focus:border-accent'

function General() {
  const { settings, updateSettings } = useApp()
  return (
    <>
      <h2 className="text-[16px] font-semibold">General</h2>
      <Field label="Theme">
        <select className={selectCls} value={settings.theme} onChange={(e) => void updateSettings({ theme: e.target.value as ThemeSetting })}>
          <option value="dark">Dark</option><option value="light">Light</option><option value="system">System</option>
        </select>
      </Field>
      <Field label="Open on startup">
        <select className={selectCls} value={settings.startupWorkspace} onChange={(e) => void updateSettings({ startupWorkspace: e.target.value as WorkspaceId })}>
          {(['projects', 'chat', 'native', 'agents', 'workflows', 'compare', 'assistants', 'skills', 'artifacts'] as WorkspaceId[]).map((w) => <option key={w} value={w}>{w}</option>)}
        </select>
      </Field>
      <Field label="Default provider">
        <select className={selectCls} value={settings.defaultProvider} onChange={(e) => void updateSettings({ defaultProvider: e.target.value as ProviderId })}>
          {(Object.keys(PROVIDER_LABEL) as ProviderId[]).map((p) => <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>)}
        </select>
      </Field>
    </>
  )
}

function Providers() {
  const [secrets, setSecrets] = useState<{ encryptionAvailable: boolean } | null>(null)
  const [list, setList] = useState<ProviderStatus[]>([])
  const [usage, setUsage] = useState<{ provider: string; requests: number; inputTokens: number; outputTokens: number }[]>([])
  const refresh = async () => {
    setSecrets(await call('secrets:status')); setList(await call('providers:list')); setUsage(await call('usage:summary'))
  }
  useEffect(() => { void refresh() }, [])
  return (
    <>
      <h2 className="text-[16px] font-semibold">API providers</h2>
      <p className="text-muted">Keys are encrypted with your Windows account (DPAPI) and never leave the main process. This window can store or delete a key, but can never read one back. Conversations send message text, attachments and (if selected) project instructions to the provider you chose.</p>
      {secrets && !secrets.encryptionAvailable && <p role="alert" className="text-danger">OS encryption is unavailable, so keys cannot be stored.</p>}
      {list.map((p) => <ProviderRow key={p.id} p={p} disabled={!secrets?.encryptionAvailable} onChange={refresh} />)}
      {usage.length > 0 && (
        <div className="rounded-lg border border-line p-4 space-y-1">
          <div className="font-medium">Usage (this device)</div>
          {usage.map((u) => <div key={u.provider} className="text-[12px] text-muted font-mono">{u.provider}: {u.requests} requests · {u.inputTokens.toLocaleString()} in · {u.outputTokens.toLocaleString()} out tokens</div>)}
        </div>
      )}
    </>
  )
}

function ProviderRow({ p, disabled, onChange }: { p: ProviderStatus; disabled: boolean; onChange: () => Promise<void> }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [testing, setTesting] = useState(false)
  async function save() {
    try { await call('secrets:set', { provider: p.id, value }); setValue(''); setError(''); await onChange() } catch (e) { setError(errMsg(e)) }
  }
  async function remove() { await call('secrets:delete', { provider: p.id }); await onChange() }
  async function test() { setTesting(true); try { await call('providers:test', { provider: p.id }); await onChange() } finally { setTesting(false) } }
  const badge = !p.configured ? <Badge>Not connected</Badge>
    : !p.lastTest ? <Badge tone="warn">Key saved — not tested</Badge>
    : p.lastTest.ok ? <Badge tone="ok">Connected</Badge> : <Badge tone="danger">Test failed</Badge>
  return (
    <div className="rounded-lg border border-line p-4 space-y-3" data-provider={p.id}>
      <div className="flex items-center gap-2">
        <KeyRound size={15} className="text-muted" />
        <span className="font-medium">{p.label}</span>
        {badge}
        <div className="flex-1" />
        {p.configured && <Button disabled={testing} onClick={test}>{testing ? 'Testing…' : 'Test connection'}</Button>}
        {p.configured && <Button variant="ghost" className="text-danger" onClick={remove}>Remove key</Button>}
      </div>
      {p.lastTest && <p className={cn('text-[12px]', p.lastTest.ok ? 'text-ok' : 'text-danger')} role={p.lastTest.ok ? undefined : 'alert'}>{p.lastTest.message}</p>}
      <div className="flex gap-2">
        <Input type="password" autoComplete="off" spellCheck={false} placeholder={p.configured ? 'Replace API key…' : 'Paste API key…'} value={value} onChange={(e) => setValue(e.target.value)} />
        <Button disabled={disabled || !value} onClick={save}>Save</Button>
      </div>
      {error && <p role="alert" className="text-danger text-[12px]">{error}</p>}
    </div>
  )
}

function NativePlatforms() {
  const [list, setList] = useState<{ id: NativePlatformId; label: string; home: string; partition: string; state: { loaded: boolean } | null }[]>([])
  const [msg, setMsg] = useState('')
  const refresh = () => call('native:list').then(setList)
  useEffect(() => { void refresh() }, [])
  async function clear(id: NativePlatformId, label: string) {
    const r = await call('native:clearSession', { platform: id })
    setMsg(r.cleared ? `${label} session cleared.` : 'Cancelled.')
    await refresh()
  }
  return (
    <>
      <h2 className="text-[16px] font-semibold">Native platforms</h2>
      <p className="text-muted">Each provider's official website runs in its own isolated, persistent session, so logins never mix and none of them can see your projects, files or API keys. OmniDesk never reads or exports cookies or tokens.</p>
      {list.map((p) => (
        <div key={p.id} className="rounded-lg border border-line p-4 space-y-2" data-native={p.id}>
          <div className="flex items-center gap-2">
            <span className="font-medium">{p.label}</span>
            <Badge>{p.state?.loaded ? 'Loaded this run' : 'Not opened yet'}</Badge>
            <div className="flex-1" />
            <Button onClick={() => void call('native:openInBrowser', { platform: p.id })}>Open in your browser</Button>
            <Button variant="ghost" className="text-danger" onClick={() => void clear(p.id, p.label)}>Sign out &amp; clear…</Button>
          </div>
          <div className="text-[11px] text-faint font-mono">{p.home} · storage partition {p.partition}</div>
        </div>
      ))}
      {msg && <p role="status" className="text-ok text-[12px]">{msg}</p>}
      <p className="text-[12px] text-faint">Signing in with Google may be refused inside any embedded browser. If so, use "Open in your browser" — OmniDesk does not try to disguise itself to get around that.</p>
    </>
  )
}

function AgentSettings() {
  const { go } = useApp()
  const [list, setList] = useState<AgentDetect[]>([])
  const [paths, setPaths] = useState<Record<string, string>>({})
  const [err, setErr] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const load = async (force = false) => { setBusy(true); try { setList(await call('agents:detect', { force })); setPaths((await call('settings:get')).agentPaths) } finally { setBusy(false) } }
  useEffect(() => { void load() }, [])
  async function setPath(id: string, path: string | null) {
    try { await call('agents:setPath', { agent: id as AgentDetect['id'], path }); setErr((e) => ({ ...e, [id]: '' })); await load(true) } catch (e) { setErr((x) => ({ ...x, [id]: errMsg(e) })) }
  }
  async function browse(id: string) { const r = await call('dialog:pickExecutable'); if (r.path) await setPath(id, r.path) }
  return (
    <>
      <div className="flex items-center gap-2"><h2 className="text-[16px] font-semibold flex-1">Coding agents</h2><Button disabled={busy} onClick={() => void load(true)}>{busy ? 'Checking…' : 'Check again'}</Button></div>
      <p className="text-muted">OmniDesk runs the official command-line agents installed on this PC, using their own sign-in. It never gives them your OmniDesk API keys. Each run asks you to confirm its permission level first.</p>
      {list.map((a) => (
        <div key={a.id} className="rounded-lg border border-line p-4 space-y-2" data-agent={a.id}>
          <div className="flex items-center gap-2">
            <span className="font-medium">{a.label}</span>
            {a.installed ? <Badge tone="ok">Installed{a.version ? ` ${a.version}` : ''}</Badge> : <Badge tone="danger">Not found</Badge>}
            <div className="flex-1" />
            {a.installed && <Button onClick={() => { useAgents.getState().setIntent({ agent: a.id }); go('agents') }}>Open sign-in terminal</Button>}
          </div>
          <div className="text-[11px] text-faint font-mono break-all">{a.path ?? '—'} {a.source === 'configured' && '(custom path)'}</div>
          {a.error && <p role="alert" className="text-danger text-[12px]">{a.error}</p>}
          <p className="text-[12px] text-muted">{a.loginHint}</p>
          <div className="flex gap-2">
            <Input aria-label={`${a.label} executable path`} placeholder="Custom executable path (optional)" value={paths[a.id] ?? ''} onChange={(e) => setPaths({ ...paths, [a.id]: e.target.value })} className="font-mono text-[12px]" />
            <Button onClick={() => void browse(a.id)}>Browse…</Button>
            <Button disabled={!paths[a.id]} onClick={() => void setPath(a.id, paths[a.id] ?? null)}>Use</Button>
            {paths[a.id] && <Button variant="ghost" onClick={() => void setPath(a.id, null)}>Auto-detect</Button>}
          </div>
          {err[a.id] && <p role="alert" className="text-danger text-[12px]">{err[a.id]}</p>}
        </div>
      ))}
      <p className="text-[12px] text-faint">Permission levels are chosen per run. OmniDesk relies on each CLI's own permission system (plan mode, sandboxes, approval modes), not an operating-system sandbox. See SECURITY.md.</p>
    </>
  )
}

function Security() {
  const [entries, setEntries] = useState<{ id: number; at: number; actor: string; action: string; detail: string }[]>([])
  const [info, setInfo] = useState<{ version: string; electron: string; userData: string } | null>(null)
  useEffect(() => { void call('audit:list', { limit: 100 }).then(setEntries); void call('app:info').then(setInfo) }, [])
  return (
    <>
      <h2 className="text-[16px] font-semibold flex items-center gap-2"><ShieldCheck size={16} />About &amp; diagnostics</h2>
      <div className="rounded-lg border border-line p-3 space-y-2 text-[12px]" data-testid="about">
        <div><span className="text-faint">Version</span> <span className="font-mono">{info?.version ?? '…'}</span> <span className="text-faint">· Electron</span> <span className="font-mono">{info?.electron ?? '…'}</span></div>
        <div><span className="text-faint">Data folder</span> <span className="font-mono break-all">{info?.userData ?? '…'}</span></div>
        <p className="text-muted">If something goes wrong, OmniDesk writes a short diagnostic log (errors only; never prompts, answers, files or keys).</p>
        <Button onClick={() => void call('app:openLogs')}>Open log folder</Button>
      </div>
      <h2 className="text-[16px] font-semibold flex items-center gap-2"><ShieldCheck size={16} />Audit log</h2>
      <p className="text-muted">Every sensitive action is recorded locally. Secret values are never written here.</p>
      <div className="rounded-lg border border-line divide-y divide-line">
        {entries.length === 0 && <div className="p-3 text-faint">No activity yet.</div>}
        {entries.map((e) => (
          <div key={e.id} className="px-3 py-2 flex gap-3 text-[12px]">
            <span className="text-faint font-mono w-[150px] shrink-0">{new Date(e.at).toLocaleString()}</span>
            <span className="font-mono text-accent w-[140px] shrink-0">{e.action}</span>
            <span className="text-muted truncate">{e.detail}</span>
          </div>
        ))}
      </div>
    </>
  )
}
