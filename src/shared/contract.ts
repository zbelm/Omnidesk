import { z } from 'zod'
import { DEFAULT_SETTINGS } from './types'
import { NATIVE_PLATFORM_IDS } from './native'
import { AGENT_IDS, MAX_TASK_CHARS } from './agents'
import { PERMISSION_LEVELS } from './types'
import { MAX_PARALLEL, MAX_STEPS } from './workflows'
import { MAX_EDIT_BYTES } from './files'
import { ASSISTANT_TOOLS, PROJECT_ACCESS } from './assistants'
import { MAX_ATTACHMENTS, MAX_IMAGE_BASE64, MAX_TEXT_CHARS } from './chat'
import { MAX_PANES, MIN_PANES } from './compare'

const providerId = z.enum(['anthropic', 'openai', 'gemini'])

const project = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  directory: z.string(),
  instructions: z.string(),
  archived: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number()
})

export const settingsSchema = z.object({
  theme: z.enum(['dark', 'light', 'system']),
  startupWorkspace: z.enum([
    'native', 'chat', 'agents', 'workflows', 'projects', 'compare', 'assistants', 'skills', 'artifacts', 'settings'
  ]),
  defaultProvider: providerId,
  projectsFolder: z.string(),
  agentPaths: z.record(z.string(), z.string())
})


const attachmentIn = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('image'), name: z.string().max(200), mime: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']), data: z.string().max(MAX_IMAGE_BASE64) }),
  z.object({ kind: z.literal('text'), name: z.string().max(200), mime: z.string().max(100), data: z.string().max(MAX_TEXT_CHARS) })
])

const conversation = z.object({
  id: z.string(), title: z.string(), provider: providerId, model: z.string(), systemPrompt: z.string(),
  projectId: z.string().nullable(), assistantId: z.string().nullable(), pinned: z.boolean(), createdAt: z.number(), updatedAt: z.number()
})

const messageView = z.object({
  id: z.string(), conversationId: z.string(), role: z.enum(['user', 'assistant']), content: z.string(),
  attachments: z.array(z.object({ kind: z.enum(['image', 'text']), name: z.string(), mime: z.string(), size: z.number() })),
  status: z.enum(['complete', 'streaming', 'error', 'stopped']), error: z.string().nullable(), model: z.string().nullable(),
  inputTokens: z.number().nullable(), outputTokens: z.number().nullable(), createdAt: z.number()
})

const modelInfo = z.object({ id: z.string(), name: z.string(), vision: z.boolean().nullable(), contextWindow: z.number().nullable() })
const ok = z.object({ ok: z.literal(true) })

const providerChannels = {
  'providers:list': {
    input: z.void(),
    output: z.array(z.object({
      id: providerId, label: z.string(), configured: z.boolean(),
      capabilities: z.object({ streaming: z.boolean(), systemPrompt: z.boolean(), imageInput: z.boolean(), textFiles: z.boolean() }),
      lastTest: z.object({ ok: z.boolean(), at: z.number(), message: z.string(), modelCount: z.number().optional() }).nullable()
    }))
  },
  'providers:test': {
    input: z.object({ provider: providerId }),
    output: z.object({ ok: z.boolean(), message: z.string(), modelCount: z.number().optional(), latencyMs: z.number().optional() })
  },
  'providers:models': { input: z.object({ provider: providerId, refresh: z.boolean().optional() }), output: z.array(modelInfo) },
  'usage:summary': {
    input: z.void(),
    output: z.array(z.object({ provider: z.string(), requests: z.number(), inputTokens: z.number(), outputTokens: z.number() }))
  },

  'chat:list': { input: z.object({ query: z.string().max(200).optional() }).optional(), output: z.array(conversation) },
  'chat:create': {
    input: z.object({ provider: providerId, model: z.string().min(1), systemPrompt: z.string().max(20000).optional(), projectId: z.string().nullable().optional(), assistantId: z.string().nullable().optional() }),
    output: conversation
  },
  'chat:get': { input: z.object({ id: z.string() }), output: z.object({ conversation, messages: z.array(messageView), streaming: z.boolean() }) },
  'chat:update': {
    input: z.object({
      id: z.string(), title: z.string().trim().min(1).max(120).optional(), pinned: z.boolean().optional(), provider: providerId.optional(),
      model: z.string().min(1).optional(), systemPrompt: z.string().max(20000).optional(), projectId: z.string().nullable().optional(), assistantId: z.string().nullable().optional()
    }),
    output: conversation
  },
  'chat:delete': { input: z.object({ id: z.string() }), output: ok },
  'chat:send': {
    input: z.object({ conversationId: z.string(), text: z.string().max(200_000), attachments: z.array(attachmentIn).max(MAX_ATTACHMENTS).default([]) }),
    output: z.object({ userMessageId: z.string(), assistantMessageId: z.string() })
  },
  'chat:regenerate': { input: z.object({ conversationId: z.string(), messageId: z.string() }), output: z.object({ assistantMessageId: z.string() }) },
  'chat:stop': { input: z.object({ conversationId: z.string() }), output: ok },
  'chat:export': { input: z.object({ id: z.string() }), output: z.object({ path: z.string().nullable() }) }
} as const

const nativeId = z.enum(NATIVE_PLATFORM_IDS)
const nativeBounds = z.object({
  x: z.number().min(0).max(20000), y: z.number().min(0).max(20000),
  width: z.number().min(0).max(20000), height: z.number().min(0).max(20000)
})
const nativeState = z.object({
  platform: nativeId, loaded: z.boolean(), loading: z.boolean(), url: z.string(), title: z.string(),
  canGoBack: z.boolean(), canGoForward: z.boolean(), error: z.string().nullable(), blockedHint: z.literal('embedded-signin-blocked').nullable()
})

const nativeChannels = {
  'native:list': {
    input: z.void(),
    output: z.array(z.object({ id: nativeId, label: z.string(), home: z.string(), partition: z.string(), state: nativeState.nullable() }))
  },
  'native:show': { input: z.object({ platform: nativeId, bounds: nativeBounds }), output: nativeState },
  'native:setBounds': { input: z.object({ platform: nativeId, bounds: nativeBounds }), output: ok },
  'native:hide': { input: z.void(), output: ok },
  'native:navigate': { input: z.object({ platform: nativeId, action: z.enum(['back', 'forward', 'reload', 'stop', 'home']) }), output: ok },
  'native:openInBrowser': { input: z.object({ platform: nativeId }), output: ok },
  'native:clearSession': { input: z.object({ platform: nativeId }), output: z.object({ cleared: z.boolean() }) }
} as const

const agentId = z.enum(AGENT_IDS)
const permission = z.enum(PERMISSION_LEVELS)
const agentStatus = z.enum(['running', 'completed', 'failed', 'cancelled'])
const agentDetect = z.object({
  id: agentId, label: z.string(), provider: z.string(), loginHint: z.string(), supportsResume: z.boolean(),
  installed: z.boolean(), path: z.string().nullable(), version: z.string().nullable(), error: z.string().nullable(), source: z.enum(['configured', 'path', 'none'])
})
const agentEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session'), externalId: z.string(), model: z.string().optional() }),
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('tool'), id: z.string(), name: z.string(), input: z.string() }),
  z.object({ type: z.literal('tool_result'), id: z.string(), ok: z.boolean(), output: z.string() }),
  z.object({ type: z.literal('notice'), level: z.enum(['info', 'warn', 'error']), text: z.string() }),
  z.object({ type: z.literal('result'), ok: z.boolean(), text: z.string(), costUsd: z.number().optional(), durationMs: z.number().optional(), inputTokens: z.number().optional(), outputTokens: z.number().optional() })
])
const agentSession = z.object({
  id: z.string(), agent: agentId, mode: z.enum(['headless', 'interactive']), projectId: z.string().nullable(), projectName: z.string().nullable(), cwd: z.string(),
  permission, task: z.string(), model: z.string().nullable(), status: agentStatus, externalId: z.string().nullable(), command: z.string(), parentId: z.string().nullable(),
  startedAt: z.number(), endedAt: z.number().nullable(), exitCode: z.number().nullable(), error: z.string().nullable(), resultText: z.string().nullable(),
  costUsd: z.number().nullable(), inputTokens: z.number().nullable(), outputTokens: z.number().nullable(), changes: z.array(z.string())
})
const agentPlan = z.object({
  planId: z.string(), agent: agentId, label: z.string(), mode: z.enum(['headless', 'interactive']), cwd: z.string(), projectId: z.string().nullable(),
  permission, permissionLabel: z.string(), command: z.string(), task: z.string(), taskChars: z.number(), model: z.string().nullable(), approvedCommands: z.array(z.string()),
  capabilities: z.array(z.string()), warnings: z.array(z.string()), disclosure: z.string(), requiresPhrase: z.boolean(), resumeSessionId: z.string().nullable()
})

const stepKind = z.enum(['api', 'agent'])
const stepStatus = z.enum(['pending', 'running', 'review', 'completed', 'failed', 'cancelled', 'skipped', 'rejected'])
const runStatus = z.enum(['running', 'paused', 'review', 'completed', 'failed', 'cancelled'])
const wfMode = z.enum(['sequential', 'parallel'])
const stepDef = z.object({
  id: z.string().min(1).max(80), name: z.string().max(80), role: z.string().max(40), kind: stepKind, provider: providerId.nullable(), model: z.string().max(100).nullable(),
  agent: z.enum(AGENT_IDS).nullable(), instructions: z.string().max(20000), permission: z.enum(PERMISSION_LEVELS), approvedCommands: z.array(z.string().max(130)).max(20),
  dependsOn: z.array(z.string().max(80)).max(MAX_STEPS), sharedFiles: z.array(z.string().max(500)).max(30), assistantId: z.string().nullable().optional()
})
const workflowDef = z.object({
  id: z.string(), name: z.string().max(120), description: z.string().max(2000), projectId: z.string(), mode: wfMode, maxParallel: z.number().int().min(1).max(MAX_PARALLEL), steps: z.array(stepDef).max(MAX_STEPS)
})
const runPlan = z.object({
  planId: z.string(), workflowId: z.string(), workflowName: z.string(), projectDir: z.string(), mode: z.string(), maxParallel: z.number(),
  steps: z.array(z.object({
    id: z.string(), name: z.string(), role: z.string(), executor: z.string(), permission: z.string(), permissionLabel: z.string(), writes: z.boolean(), dataSent: z.string(),
    sharedFiles: z.array(z.object({ path: z.string(), chars: z.number(), truncated: z.boolean() }))
  })),
  warnings: z.array(z.string()), blockers: z.array(z.string()), needsGitInit: z.boolean(), dirtyCount: z.number()
})
const runView = z.object({
  id: z.string(), workflowId: z.string().nullable(), workflowName: z.string(), projectId: z.string().nullable(), projectDir: z.string(), mode: wfMode, maxParallel: z.number(),
  status: runStatus, startedAt: z.number(), endedAt: z.number().nullable()
})
const runStepView = z.object({
  id: z.string(), stepId: z.string(), position: z.number(), name: z.string(), role: z.string(), kind: stepKind, provider: providerId.nullable(), model: z.string().nullable(), agent: z.enum(AGENT_IDS).nullable(),
  permission: z.enum(PERMISSION_LEVELS), dependsOn: z.array(z.string()), sharedFiles: z.array(z.string()), status: stepStatus, attempt: z.number(), output: z.string(), error: z.string().nullable(),
  sessionId: z.string().nullable(), startedAt: z.number().nullable(), endedAt: z.number().nullable(), inputTokens: z.number().nullable(), outputTokens: z.number().nullable(), costUsd: z.number().nullable(),
  instructions: z.string(), prompt: z.string(), review: z.object({ total: z.number(), pending: z.number(), approved: z.number(), rejected: z.number() }).nullable()
})
const reviewFile = z.object({
  path: z.string(), status: z.enum(['added', 'modified', 'deleted']), binary: z.boolean(), patch: z.string(), decision: z.enum(['pending', 'approved', 'rejected']),
  conflict: z.enum(['modified-in-project', 'exists-in-project', 'deleted-in-project']).nullable()
})
const paths = z.array(z.string().max(1000)).max(2000)

const readResult = z.object({
  kind: z.enum(['text', 'image', 'pdf', 'binary']), mime: z.string(), size: z.number(), mtime: z.number(),
  text: z.string().optional(), base64: z.string().optional(), tooLarge: z.boolean().optional()
})
const artifactKind = z.enum(['html', 'markdown', 'code', 'image', 'pdf', 'data', 'other'])
const relPath = z.string().max(1000)

const filesChannels = {
  'files:list': {
    input: z.object({ projectId: z.string(), path: relPath.optional() }),
    output: z.array(z.object({ name: z.string(), isDir: z.boolean(), size: z.number(), mtime: z.number() }))
  },
  'files:read': { input: z.object({ projectId: z.string(), path: relPath }), output: readResult },
  'files:write': {
    input: z.object({ projectId: z.string(), path: relPath, content: z.string().max(MAX_EDIT_BYTES + 1000), expectedMtime: z.number().optional(), force: z.boolean().optional() }),
    output: z.object({ mtime: z.number() })
  },
  'files:versions': {
    input: z.object({ projectId: z.string(), path: relPath }),
    output: z.array(z.object({ id: z.number(), at: z.number(), size: z.number(), source: z.string() }))
  },
  'files:version': { input: z.object({ id: z.number() }), output: z.object({ id: z.number(), projectId: z.string(), path: z.string(), content: z.string(), at: z.number(), source: z.string() }) },
  'files:restore': { input: z.object({ id: z.number() }), output: z.object({ mtime: z.number(), path: z.string() }) },
  'files:previewUrl': { input: z.object({ projectId: z.string(), path: relPath }), output: z.object({ url: z.string() }) },
  'files:openExternally': { input: z.object({ projectId: z.string(), path: relPath }), output: ok },
  'files:export': { input: z.object({ projectId: z.string(), path: relPath }), output: z.object({ path: z.string().nullable() }) },
  'files:search': {
    input: z.object({ projectId: z.string(), query: z.string().max(200) }),
    output: z.array(z.object({ path: z.string(), line: z.number().optional(), text: z.string().optional() }))
  },
  'files:watch': { input: z.object({ projectId: z.string().nullable() }), output: ok },
  'artifacts:list': {
    input: z.object({ projectId: z.string().optional() }).optional(),
    output: z.array(z.object({ id: z.string(), projectId: z.string(), name: z.string(), path: z.string(), kind: artifactKind, source: z.enum(['user', 'workflow']), createdAt: z.number(), exists: z.boolean(), mtime: z.number().nullable() }))
  },
  'artifacts:add': { input: z.object({ projectId: z.string(), path: relPath, name: z.string().max(200).optional() }), output: z.object({ id: z.string() }) },
  'artifacts:remove': { input: z.object({ id: z.string() }), output: ok },
  'artifacts:fromText': { input: z.object({ projectId: z.string(), name: z.string().min(1).max(200), content: z.string().max(MAX_EDIT_BYTES) }), output: z.object({ id: z.string(), path: z.string() }) },
  'artifacts:export': { input: z.object({ ids: z.array(z.string()).min(1).max(500) }), output: z.object({ dir: z.string().nullable(), copied: z.number() }) }
} as const

const scopeEnum = z.enum(['global', 'project'])
const skillView = z.object({
  id: z.string(), name: z.string(), description: z.string(), body: z.string(), scope: scopeEnum, projectId: z.string().nullable(), enabled: z.boolean(),
  source: z.enum(['user', 'imported']), extra: z.record(z.string(), z.string()), resourceNames: z.array(z.string()), createdAt: z.number(), updatedAt: z.number()
})
const assistantView = z.object({
  id: z.string(), name: z.string(), description: z.string(), instructions: z.string(), provider: providerId.nullable(), model: z.string().nullable(),
  allowedTools: z.array(z.enum(ASSISTANT_TOOLS)), projectAccess: z.enum(PROJECT_ACCESS), scope: scopeEnum, projectId: z.string().nullable(), skillIds: z.array(z.string()),
  permissionCap: z.enum(PERMISSION_LEVELS), createdAt: z.number(), updatedAt: z.number()
})
const assistantContextView = z.object({
  system: z.string(), includeProjectInstructions: z.boolean(), includeProjectFiles: z.boolean(), permissionCap: z.enum(PERMISSION_LEVELS),
  provider: providerId.nullable(), model: z.string().nullable(), skills: z.array(z.object({ id: z.string(), name: z.string() })), skipped: z.array(z.object({ name: z.string(), reason: z.string() }))
})

const assistantChannels = {
  'skills:list': { input: z.object({ projectId: z.string().nullable().optional() }).optional(), output: z.array(skillView) },
  'skills:save': {
    input: z.object({ id: z.string().optional(), name: z.string().max(80), description: z.string().max(1100), body: z.string().max(110_000), scope: scopeEnum, projectId: z.string().nullable(), enabled: z.boolean() }),
    output: skillView
  },
  'skills:setEnabled': { input: z.object({ id: z.string(), enabled: z.boolean() }), output: skillView },
  'skills:delete': { input: z.object({ id: z.string() }), output: ok },
  'skills:import': { input: z.object({ scope: scopeEnum, projectId: z.string().nullable() }), output: z.object({ skill: skillView.nullable(), skipped: z.array(z.string()) }) },
  'skills:export': { input: z.object({ id: z.string() }), output: z.object({ path: z.string().nullable(), files: z.number() }) },
  'assistants:list': { input: z.object({ projectId: z.string().nullable().optional() }).optional(), output: z.array(assistantView) },
  'assistants:save': {
    input: z.object({
      id: z.string().optional(), name: z.string().max(120), description: z.string().max(1000), instructions: z.string().max(50_000), provider: providerId.nullable(), model: z.string().max(100).nullable(),
      allowedTools: z.array(z.string().max(40)).max(10), projectAccess: z.enum(PROJECT_ACCESS), scope: scopeEnum, projectId: z.string().nullable(), skillIds: z.array(z.string()).max(50)
    }),
    output: assistantView
  },
  'assistants:delete': { input: z.object({ id: z.string() }), output: ok },
  'assistants:context': { input: z.object({ id: z.string(), projectId: z.string().nullable().optional() }), output: assistantContextView }
} as const

const compareStatus = z.enum(['running', 'complete', 'error', 'stopped', 'skipped'])
const compareResult = z.object({
  id: z.string(), position: z.number(), provider: providerId, model: z.string(), status: compareStatus, content: z.string(), error: z.string().nullable(), note: z.string().nullable(),
  inputTokens: z.number().nullable(), outputTokens: z.number().nullable(), startedAt: z.number().nullable(), firstTokenAt: z.number().nullable(), endedAt: z.number().nullable()
})
const comparisonView = z.object({
  id: z.string(), title: z.string(), prompt: z.string(), systemPrompt: z.string(), projectId: z.string().nullable(), assistantId: z.string().nullable(),
  attachments: z.array(z.object({ kind: z.enum(['image', 'text']), name: z.string(), mime: z.string(), size: z.number() })), createdAt: z.number(), results: z.array(compareResult)
})

const compareChannels = {
  'compare:list': {
    input: z.void(),
    output: z.array(z.object({ id: z.string(), title: z.string(), createdAt: z.number(), results: z.array(z.object({ provider: providerId, model: z.string(), status: compareStatus })) }))
  },
  'compare:get': { input: z.object({ id: z.string() }), output: comparisonView },
  'compare:start': {
    input: z.object({
      prompt: z.string().max(200_000), attachments: z.array(attachmentIn).max(MAX_ATTACHMENTS).default([]),
      targets: z.array(z.object({ provider: providerId, model: z.string().min(1).max(200) })).min(MIN_PANES).max(MAX_PANES),
      systemPrompt: z.string().max(20000).optional(), projectId: z.string().nullable().optional(), assistantId: z.string().nullable().optional()
    }),
    output: z.object({ id: z.string() })
  },
  'compare:stop': { input: z.object({ id: z.string(), resultId: z.string().optional() }), output: ok },
  'compare:retry': { input: z.object({ resultId: z.string() }), output: ok },
  'compare:delete': { input: z.object({ id: z.string() }), output: ok },
  'compare:continue': { input: z.object({ resultId: z.string() }), output: z.object({ conversationId: z.string() }) },
  'compare:export': { input: z.object({ id: z.string(), format: z.enum(['markdown', 'json']) }), output: z.object({ path: z.string().nullable() }) }
} as const

const workflowChannels = {
  'workflows:list': {
    input: z.object({ projectId: z.string().optional() }).optional(),
    output: z.array(z.object({ id: z.string(), name: z.string(), description: z.string(), projectId: z.string(), mode: wfMode, updatedAt: z.number(), stepCount: z.number() }))
  },
  'workflows:get': { input: z.object({ id: z.string() }), output: workflowDef },
  'workflows:save': { input: workflowDef.extend({ id: z.string().optional() }), output: workflowDef },
  'workflows:delete': { input: z.object({ id: z.string() }), output: ok },
  'workflows:prepareRun': { input: z.object({ workflowId: z.string() }), output: runPlan },
  'workflows:startRun': { input: z.object({ planId: z.string(), confirmed: z.boolean(), allowGitInit: z.boolean().optional() }), output: z.object({ runId: z.string() }) },
  'runs:list': {
    input: z.object({ workflowId: z.string().optional() }).optional(),
    output: z.array(runView.extend({ steps: z.array(z.object({ name: z.string(), status: stepStatus })) }))
  },
  'runs:get': {
    input: z.object({ runId: z.string() }),
    output: z.object({
      run: runView, steps: z.array(runStepView),
      events: z.array(z.object({ id: z.number(), at: z.number(), level: z.enum(['info', 'warn', 'error']), message: z.string(), stepId: z.string().nullable(), stepName: z.string().nullable() }))
    })
  },
  'runs:pause': { input: z.object({ runId: z.string() }), output: ok },
  'runs:resume': { input: z.object({ runId: z.string() }), output: ok },
  'runs:cancel': { input: z.object({ runId: z.string() }), output: ok },
  'runs:delete': { input: z.object({ runId: z.string() }), output: ok },
  'runs:retryStep': { input: z.object({ stepId: z.string() }), output: ok },
  'runs:review': { input: z.object({ stepId: z.string() }), output: z.object({ step: z.object({ id: z.string(), name: z.string(), status: z.string() }), files: z.array(reviewFile) }) },
  'runs:applyReview': {
    input: z.object({ stepId: z.string(), approve: paths, reject: paths, overwrite: paths }),
    output: z.object({ applied: z.array(z.string()), skipped: z.array(z.object({ path: z.string(), reason: z.string() })), finished: z.boolean() })
  },
  'runs:rejectStep': { input: z.object({ stepId: z.string() }), output: ok }
} as const

const agentChannels = {
  'agents:detect': { input: z.object({ force: z.boolean().optional() }).optional(), output: z.array(agentDetect) },
  'agents:setPath': { input: z.object({ agent: agentId, path: z.string().max(1000).nullable() }), output: agentDetect.omit({ id: true, label: true, provider: true, loginHint: true, supportsResume: true }) },
  'agents:prepare': {
    input: z.object({
      agent: agentId, mode: z.enum(['headless', 'interactive']), projectId: z.string().nullable(), task: z.string().max(MAX_TASK_CHARS + 1000).default(''),
      permission, model: z.string().max(100).optional(), approvedCommands: z.array(z.string().max(130)).max(20).optional(), resumeSessionId: z.string().optional()
    }),
    output: agentPlan
  },
  'agents:start': { input: z.object({ planId: z.string(), confirmed: z.boolean(), phrase: z.string().max(40).optional() }), output: z.object({ sessionId: z.string() }) },
  'agents:cancel': { input: z.object({ sessionId: z.string() }), output: ok },
  'agents:list': { input: z.void(), output: z.array(agentSession) },
  'agents:get': {
    input: z.object({ id: z.string() }),
    output: z.object({ session: agentSession, events: z.array(z.object({ seq: z.number(), at: z.number(), event: agentEventSchema })), pty: z.string().nullable() })
  },
  'agents:input': { input: z.object({ sessionId: z.string(), data: z.string().max(20000) }), output: ok },
  'agents:resize': { input: z.object({ sessionId: z.string(), cols: z.number().int().min(10).max(500), rows: z.number().int().min(3).max(200) }), output: ok },
  'agents:delete': { input: z.object({ id: z.string() }), output: ok }
} as const

/**
 * Single source of truth for IPC. Every channel validates input in the main process
 * and the preload only exposes channels listed here.
 */
export const contract = {
  'app:info': {
    input: z.void(),
    output: z.object({ version: z.string(), platform: z.string(), electron: z.string(), userData: z.string(), e2e: z.boolean() })
  },
  'app:openLogs': { input: z.void(), output: z.object({ file: z.string() }) },
  'app:reportError': { input: z.object({ where: z.string().max(100), message: z.string().max(2000), stack: z.string().max(4000).optional() }), output: z.object({ ok: z.literal(true) }) },
  'settings:get': { input: z.void(), output: settingsSchema },
  'settings:update': { input: settingsSchema.omit({ agentPaths: true }).partial(), output: settingsSchema },

  'secrets:set': {
    input: z.object({ provider: providerId, value: z.string().min(1).max(4096) }),
    output: z.object({ ok: z.literal(true) })
  },
  'secrets:status': {
    input: z.void(),
    output: z.object({ encryptionAvailable: z.boolean(), configured: z.record(z.string(), z.boolean()) })
  },
  'secrets:delete': { input: z.object({ provider: providerId }), output: z.object({ ok: z.literal(true) }) },

  'projects:list': { input: z.object({ includeArchived: z.boolean().optional() }).optional(), output: z.array(project) },
  'projects:create': {
    input: z.object({
      name: z.string().trim().min(1).max(120),
      description: z.string().max(2000).optional(),
      directory: z.string().min(1),
      instructions: z.string().max(20000).optional()
    }),
    output: project
  },
  'projects:update': {
    input: z.object({
      id: z.string(),
      name: z.string().trim().min(1).max(120).optional(),
      description: z.string().max(2000).optional(),
      instructions: z.string().max(20000).optional(),
      directory: z.string().min(1).optional()
    }),
    output: project
  },
  'projects:archive': { input: z.object({ id: z.string(), archived: z.boolean() }), output: project },
  'projects:delete': {
    input: z.object({ id: z.string(), confirmName: z.string() }),
    output: z.object({ ok: z.literal(true) })
  },
  'projects:listFiles': {
    input: z.object({ id: z.string(), relPath: z.string().optional() }),
    output: z.array(z.object({ name: z.string(), isDir: z.boolean(), size: z.number() }))
  },

  'dialog:pickFolder': { input: z.void(), output: z.object({ path: z.string().nullable() }) },
  'dialog:pickExecutable': { input: z.void(), output: z.object({ path: z.string().nullable() }) },

  'audit:list': {
    input: z.object({ limit: z.number().int().min(1).max(500).optional() }).optional(),
    output: z.array(z.object({ id: z.number(), at: z.number(), actor: z.string(), action: z.string(), detail: z.string() }))
  },
  ...providerChannels,
  ...nativeChannels,
  ...agentChannels,
  ...workflowChannels,
  ...filesChannels,
  ...assistantChannels,
  ...compareChannels
} as const

export type Contract = typeof contract
export type ChannelName = keyof Contract
export type ChannelInput<K extends ChannelName> = z.input<Contract[K]['input']>
export type ChannelOutput<K extends ChannelName> = z.output<Contract[K]['output']>
export const CHANNELS = Object.keys(contract) as ChannelName[]
export { DEFAULT_SETTINGS }
