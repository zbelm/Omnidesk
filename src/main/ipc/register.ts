import { writeFileSync } from 'node:fs'
import { app, dialog, ipcMain, safeStorage, shell, BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { contract, type ChannelName, type ChannelInput, type ChannelOutput } from '@shared/contract'
import type { Db } from '../db'
import { createAudit } from '../services/audit'
import { createSettings } from '../services/settings'
import { createSecrets } from '../services/secrets'
import { createProjects } from '../services/projects'
import { createChat } from '../services/chat'
import { createProviders } from '../services/providers'
import { allAdapters, getAdapter } from '../providers/registry'
import { CHAT_EVENT_CHANNEL } from '@shared/chat'
import { createCompare } from '../services/compare'
import { COMPARE_EVENT_CHANNEL } from '@shared/compare'
import { createNative } from '../native/manager'
import { createAgents } from '../services/agents'
import { claudeAdapter } from '../agents/claude'
import { geminiAdapter } from '../agents/gemini'
import { codexAdapter } from '../agents/codex'
import { AGENT_EVENT_CHANNEL } from '@shared/agents'
import { createWorkflowStore } from '../services/workflows'
import { createOrchestrator } from '../orchestrator/engine'
import { WORKFLOW_EVENT_CHANNEL } from '@shared/workflows'
import { extname, join } from 'node:path'
import { createFiles, toRel } from '../services/files'
import { createAssistants } from '../services/assistants'
import { createPreviews, createWatcher } from '../services/previews'
import { resolveInside } from '../services/pathGuard'
import { FILES_EVENT_CHANNEL, OPENABLE_EXTERNALLY } from '@shared/files'
import { PLATFORMS, applyTestOverrides } from '../native/platforms'
import type { ProviderId } from '@shared/types'
import type { Logger } from '../services/logger'

type Handler<K extends ChannelName> = (input: ChannelInput<K>, event: IpcMainInvokeEvent) => ChannelOutput<K> | Promise<ChannelOutput<K>>

const PROVIDERS = ['anthropic', 'openai', 'gemini'] as const

export interface IpcHandle { destroy(): void; preview(url: string, method: string): { status: number; headers: Record<string, string>; body: Buffer | string } }

export function registerIpc(db: Db, getWindow: () => BrowserWindow | null, trustedOrigin: (url: string) => boolean, log: Logger): IpcHandle {
  const audit = createAudit(db)
  const settings = createSettings(db)
  const secrets = createSecrets(db, {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (p) => safeStorage.encryptString(p),
    decrypt: (d) => safeStorage.decryptString(d)
  })
  const projects = createProjects(db, audit)
  const getKey = (id: ProviderId) => secrets.get(`provider:${id}`)
  const providers = createProviders({ adapters: allAdapters, getAdapter, getKey, audit })
  const assistants = createAssistants(db, audit)
  const assistantContext = (id: string, projectId: string | null) => { try { return assistants.buildContext(id, projectId) } catch { return null } } // null if it was deleted
  const chat = createChat({
    db, audit, getAdapter, getKey, assistantContext,
    emit: (ev) => { const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send(CHAT_EVENT_CHANNEL, ev) }
  })
  chat.recoverInterrupted()
  const compare = createCompare({
    db, audit, getAdapter, getKey, getModels: (id) => providers.models(id), systemText: (s) => chat.systemText(s),
    importExchange: (i) => chat.importExchange(i),
    emit: (p) => { const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send(COMPARE_EVENT_CHANNEL, p) }
  })
  compare.recoverInterrupted()
  const agents = createAgents({
    db, audit, adapters: [claudeAdapter, geminiAdapter, codexAdapter],
    getPaths: () => settings.get().agentPaths,
    setPaths: (p) => { settings.update({ agentPaths: p }) },
    agentHome: join(app.getPath('userData'), 'agent-home'),
    push: (p) => { const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send(AGENT_EVENT_CHANNEL, p) }
  })
  agents.recoverInterrupted()
  const projectDir = (id: string) => projects.get(id).directory
  const files = createFiles(db, audit, projectDir)
  const previews = createPreviews(projectDir)
  const watcher = createWatcher(projectDir, (projectId, paths) => { const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send(FILES_EVENT_CHANNEL, { projectId, paths }) })
  const workflowStore = createWorkflowStore(db, audit, (id) => assistants.capOf(id))
  const orchestrator = createOrchestrator({
    db, audit, workflows: workflowStore, agents, getAdapter, getKey, assistantContext, beforeApply: (projectId, paths) => files.snapshotBeforeApply(projectId, paths),
    getProject: (id) => { const p = projects.get(id); return { id: p.id, name: p.name, directory: p.directory, instructions: p.instructions } },
    worktreesRoot: join(app.getPath('userData'), 'worktrees'),
    emit: (p) => { const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send(WORKFLOW_EVENT_CHANNEL, p) }
  })
  orchestrator.recover()
  const testMode = process.env['OMNIDESK_E2E'] === '1'
  const native = createNative({
    defs: testMode ? applyTestOverrides(PLATFORMS, process.env['OMNIDESK_E2E_NATIVE_URLS']) : PLATFORMS,
    getWindow, audit, testMode
  })

  function handle<K extends ChannelName>(channel: K, fn: Handler<K>): void {
    ipcMain.handle(channel, async (event, raw) => {
      // Only our own renderer frame may call in (never a remote page).
      const url = event.senderFrame?.url ?? ''
      if (!trustedOrigin(url)) throw new Error(`Blocked IPC from untrusted origin: ${url}`)
      const parsed = contract[channel].input.safeParse(raw)
      if (!parsed.success) throw new Error(`Invalid input for ${channel}: ${parsed.error.message}`)
      try {
        const out = await fn(parsed.data as ChannelInput<K>, event)
        return contract[channel].output.parse(out)
      } catch (e) {
        log.warn(`ipc:${channel}`, e instanceof Error ? e.message : String(e)) // channel + message only, never the input
        throw e
      }
    })
  }

  handle('app:info', () => ({
    version: app.getVersion(), platform: process.platform, electron: process.versions.electron, userData: app.getPath('userData'), e2e: testMode
  }))
  handle('app:openLogs', () => { shell.showItemInFolder(log.file); return { file: log.file } })
  handle('app:reportError', ({ where, message, stack }) => {
    log.error(`renderer:${where}`, new Error(stack ? `${message} | ${stack.split('\n').slice(0, 4).join(' <- ')}` : message))
    return { ok: true as const }
  })
  handle('settings:get', () => settings.get())
  handle('settings:update', (patch) => {
    const next = settings.update(patch)
    audit.log('user', 'settings.update', Object.keys(patch).join(','))
    return next
  })

  handle('secrets:set', ({ provider, value }) => {
    secrets.set(`provider:${provider}`, value)
    providers.invalidate(provider)
    audit.log('user', 'secret.set', provider) // never log the value
    return { ok: true as const }
  })
  handle('secrets:status', () => ({
    encryptionAvailable: secrets.available(),
    configured: Object.fromEntries(PROVIDERS.map((p) => [p, secrets.has(`provider:${p}`)]))
  }))
  handle('secrets:delete', ({ provider }) => {
    secrets.delete(`provider:${provider}`)
    providers.invalidate(provider)
    audit.log('user', 'secret.delete', provider)
    return { ok: true as const }
  })

  handle('projects:list', (i) => projects.list(i?.includeArchived))
  handle('projects:create', (i) => projects.create(i))
  handle('projects:update', ({ id, ...patch }) => projects.update(id, patch))
  handle('projects:archive', ({ id, archived }) => projects.archive(id, archived))
  handle('projects:delete', ({ id, confirmName }) => { projects.delete(id, confirmName); return { ok: true as const } })
  handle('projects:listFiles', ({ id, relPath }) => projects.listFiles(id, relPath))

  handle('dialog:pickFolder', async () => {
    const win = getWindow()
    const r = win
      ? await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return { path: r.canceled ? null : (r.filePaths[0] ?? null) }
  })

  handle('dialog:pickExecutable', async () => {
    const win = getWindow()
    const opts: Electron.OpenDialogOptions = { properties: ['openFile'], filters: [{ name: 'Executables', extensions: ['exe', 'cmd', 'bat', 'js', 'mjs', 'cjs'] }] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return { path: r.canceled ? null : (r.filePaths[0] ?? null) }
  })

  handle('audit:list', (i) => audit.list(i?.limit))

  handle('agents:detect', (i) => agents.detectAll(i?.force))
  handle('agents:setPath', async ({ agent, path }) => { const { installed, path: p, version, error, source } = await agents.setPath(agent, path); return { installed, path: p, version, error, source } })
  handle('agents:prepare', (i) => agents.prepare({ ...i, task: i.task ?? '' }))
  handle('agents:start', ({ planId, confirmed, phrase }) => agents.start(planId, confirmed, phrase))
  handle('agents:cancel', ({ sessionId }) => { agents.cancel(sessionId); return { ok: true as const } })
  handle('agents:list', () => agents.list())
  handle('agents:get', ({ id }) => agents.get(id))
  handle('agents:input', ({ sessionId, data }) => { agents.input(sessionId, data); return { ok: true as const } })
  handle('agents:resize', ({ sessionId, cols, rows }) => { agents.resize(sessionId, cols, rows); return { ok: true as const } })
  handle('agents:delete', ({ id }) => { agents.delete(id); return { ok: true as const } })

  handle('files:list', ({ projectId, path }) => files.list(projectId, path))
  handle('files:read', ({ projectId, path }) => files.read(projectId, path))
  handle('files:write', ({ projectId, path, content, expectedMtime, force }) => files.write(projectId, path, content, { expectedMtime, force }))
  handle('files:versions', ({ projectId, path }) => files.versions(projectId, path))
  handle('files:version', ({ id }) => files.version(id))
  handle('files:restore', ({ id }) => files.restore(id))
  handle('files:previewUrl', ({ projectId, path }) => { files.read(projectId, path); return { url: previews.urlFor(projectId, toRel(path)) } })
  handle('files:search', ({ projectId, query }) => files.search(projectId, query))
  handle('files:watch', ({ projectId }) => { watcher.watch(projectId); return { ok: true as const } })
  handle('files:openExternally', async ({ projectId, path }) => {
    const abs = resolveInside(projectDir(projectId), toRel(path))
    if (!OPENABLE_EXTERNALLY.includes(extname(abs).toLowerCase())) throw new Error('For safety, only documents, pages and images can be opened outside OmniDesk.')
    audit.log('user', 'file.openExternally', `${projectId}:${toRel(path)}`)
    const rec = (globalThis as unknown as { __omni?: { externalOpens: string[] } }).__omni
    if (testMode && rec) rec.externalOpens.push(`file:${toRel(path)}`)
    else { const err = await shell.openPath(abs); if (err) throw new Error(err) }
    return { ok: true as const }
  })
  handle('files:export', async ({ projectId, path }) => {
    const rel = toRel(path)
    if (testMode && process.env['OMNIDESK_E2E_EXPORT_DIR']) { const dest = join(process.env['OMNIDESK_E2E_EXPORT_DIR'], rel.split('/').pop() as string); files.copyOut(projectId, rel, dest); return { path: dest } }
    const win = getWindow()
    const opts = { defaultPath: rel.split('/').pop() as string }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return { path: null }
    files.copyOut(projectId, rel, r.filePath)
    return { path: r.filePath }
  })
  handle('skills:list', (i) => assistants.listSkills(i?.projectId))
  handle('skills:save', (i) => assistants.saveSkill(i))
  handle('skills:setEnabled', ({ id, enabled }) => assistants.setSkillEnabled(id, enabled))
  handle('skills:delete', ({ id }) => { assistants.deleteSkill(id); return { ok: true as const } })
  handle('skills:import', async ({ scope, projectId }) => {
    let dir: string | null
    if (testMode && process.env['OMNIDESK_E2E_SKILL_DIR']) dir = process.env['OMNIDESK_E2E_SKILL_DIR']
    else {
      const win = getWindow()
      const opts: Electron.OpenDialogOptions = { properties: ['openDirectory'], title: 'Choose a skill folder (it must contain SKILL.md)' }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      dir = r.canceled ? null : (r.filePaths[0] ?? null)
    }
    return dir ? assistants.importSkillFolder(dir, scope, projectId) : { skill: null, skipped: [] }
  })
  handle('skills:export', async ({ id }) => {
    let dir: string | null
    if (testMode && process.env['OMNIDESK_E2E_EXPORT_DIR']) dir = process.env['OMNIDESK_E2E_EXPORT_DIR']
    else {
      const win = getWindow()
      const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'], title: 'Export the skill into a folder…' }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      dir = r.canceled ? null : (r.filePaths[0] ?? null)
    }
    return dir ? assistants.exportSkill(id, dir) : { path: null, files: 0 }
  })
  handle('assistants:list', (i) => assistants.listAssistants(i?.projectId))
  handle('assistants:save', (i) => assistants.saveAssistant({ ...i, allowedTools: i.allowedTools }))
  handle('assistants:delete', ({ id }) => { assistants.deleteAssistant(id); return { ok: true as const } })
  handle('assistants:context', ({ id, projectId }) => assistants.buildContext(id, projectId ?? null))

  handle('artifacts:list', (i) => files.listArtifacts(i?.projectId))
  handle('artifacts:add', ({ projectId, path, name }) => ({ id: files.addArtifact(projectId, path, name) }))
  handle('artifacts:remove', ({ id }) => { files.removeArtifact(id); return { ok: true as const } })
  handle('artifacts:fromText', ({ projectId, name, content }) => files.createFromText(projectId, name, content, 'workflow'))
  handle('artifacts:export', async ({ ids }) => {
    let dir: string | null
    if (testMode && process.env['OMNIDESK_E2E_EXPORT_DIR']) dir = process.env['OMNIDESK_E2E_EXPORT_DIR']
    else {
      const win = getWindow()
      const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'], title: 'Export artifacts to…' }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      dir = r.canceled ? null : (r.filePaths[0] ?? null)
    }
    return dir ? { dir, copied: files.exportArtifacts(ids, dir) } : { dir: null, copied: 0 }
  })

  handle('workflows:list', (i) => workflowStore.list(i?.projectId))
  handle('workflows:get', ({ id }) => workflowStore.get(id))
  handle('workflows:save', (def) => workflowStore.save(def))
  handle('workflows:delete', ({ id }) => { workflowStore.delete(id); return { ok: true as const } })
  handle('workflows:prepareRun', ({ workflowId }) => orchestrator.prepareRun(workflowId))
  handle('workflows:startRun', ({ planId, confirmed, allowGitInit }) => orchestrator.startRun(planId, confirmed, !!allowGitInit))
  handle('runs:list', (i) => orchestrator.listRuns(i?.workflowId))
  handle('runs:get', ({ runId }) => orchestrator.getRun(runId))
  handle('runs:pause', ({ runId }) => { orchestrator.pause(runId); return { ok: true as const } })
  handle('runs:resume', ({ runId }) => { orchestrator.resume(runId); return { ok: true as const } })
  handle('runs:cancel', ({ runId }) => { orchestrator.cancel(runId); return { ok: true as const } })
  handle('runs:delete', async ({ runId }) => { await orchestrator.deleteRun(runId); return { ok: true as const } })
  handle('runs:retryStep', ({ stepId }) => { orchestrator.retryStep(stepId); return { ok: true as const } })
  handle('runs:review', ({ stepId }) => orchestrator.getReview(stepId))
  handle('runs:applyReview', ({ stepId, approve, reject, overwrite }) => orchestrator.applyReview(stepId, { approve, reject, overwrite }))
  handle('runs:rejectStep', async ({ stepId }) => { await orchestrator.rejectStep(stepId); return { ok: true as const } })

  handle('native:list', () => native.list())
  handle('native:show', ({ platform, bounds }) => native.show(platform, bounds))
  handle('native:setBounds', ({ platform, bounds }) => { native.setBounds(platform, bounds); return { ok: true as const } })
  handle('native:hide', () => { native.hide(); return { ok: true as const } })
  handle('native:navigate', ({ platform, action }) => { native.navigate(platform, action); return { ok: true as const } })
  handle('native:openInBrowser', ({ platform }) => { native.openInBrowser(platform); return { ok: true as const } })
  handle('native:clearSession', async ({ platform }) => ({ cleared: await native.clearSession(platform) }))

  handle('providers:list', () => providers.status((id) => secrets.has(`provider:${id}`)))
  handle('providers:test', ({ provider }) => providers.test(provider))
  handle('providers:models', ({ provider, refresh }) => providers.models(provider, refresh))
  handle('usage:summary', () => chat.usageSummary())

  handle('chat:list', (i) => chat.list(i?.query))
  handle('chat:create', (i) => chat.create(i))
  handle('chat:get', ({ id }) => chat.get(id))
  handle('chat:update', ({ id, ...patch }) => chat.update(id, patch))
  handle('chat:delete', ({ id }) => { chat.delete(id); return { ok: true as const } })
  handle('chat:send', ({ conversationId, text, attachments }) => chat.send(conversationId, text, attachments ?? []))
  handle('chat:regenerate', ({ conversationId, messageId }) => chat.regenerate(conversationId, messageId))
  handle('chat:stop', ({ conversationId }) => { chat.stop(conversationId); return { ok: true as const } })
  handle('chat:export', async ({ id }) => {
    const { conversation } = chat.get(id)
    const win = getWindow()
    const opts = { defaultPath: `${conversation.title.replace(/[^\w\- ]+/g, '').trim() || 'conversation'}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return { path: null }
    writeFileSync(r.filePath, chat.exportMarkdown(id), 'utf8')
    audit.log('user', 'chat.export', conversation.id)
    return { path: r.filePath }
  })
  handle('compare:list', () => compare.list())
  handle('compare:get', ({ id }) => compare.get(id))
  handle('compare:start', (i) => compare.start({ ...i, attachments: i.attachments ?? [] }))
  handle('compare:stop', ({ id, resultId }) => { compare.stop(id, resultId); return { ok: true as const } })
  handle('compare:retry', async ({ resultId }) => { await compare.retry(resultId); return { ok: true as const } })
  handle('compare:delete', ({ id }) => { compare.delete(id); return { ok: true as const } })
  handle('compare:continue', ({ resultId }) => ({ conversationId: compare.continueInChat(resultId).id }))
  handle('compare:export', async ({ id, format }) => {
    const { text, suggestedName } = compare.exportAs(id, format)
    if (testMode && process.env['OMNIDESK_E2E_EXPORT_DIR']) {
      const p = join(process.env['OMNIDESK_E2E_EXPORT_DIR'], suggestedName)
      writeFileSync(p, text, 'utf8')
      return { path: p }
    }
    const win = getWindow()
    const opts = { defaultPath: suggestedName, filters: format === 'markdown' ? [{ name: 'Markdown', extensions: ['md'] }] : [{ name: 'JSON', extensions: ['json'] }] }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return { path: null }
    writeFileSync(r.filePath, text, 'utf8')
    return { path: r.filePath }
  })
  return { destroy: () => { watcher.stop(); compare.killAll(); orchestrator.killAll(); agents.killAll(); native.destroy() }, preview: (url, method) => previews.handle(url, method) }
}
