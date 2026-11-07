import { sqliteTable, text, integer, blob, real, primaryKey, index } from 'drizzle-orm/sqlite-core'
import type { ProviderId } from '@shared/types'

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull()
})

/** Ciphertext only (Electron safeStorage / DPAPI). Never exposed to the renderer. */
export const secrets = sqliteTable('secrets', {
  name: text('name').primaryKey(),
  ciphertext: blob('ciphertext', { mode: 'buffer' }).notNull(),
  updatedAt: integer('updated_at').notNull()
})

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  directory: text('directory').notNull(),
  instructions: text('instructions').notNull().default(''),
  archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
})

export const auditLogs = sqliteTable('audit_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  at: integer('at').notNull(),
  actor: text('actor').notNull(),
  action: text('action').notNull(),
  detail: text('detail').notNull().default('')
})

export const conversations = sqliteTable('conversations', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  provider: text('provider').$type<ProviderId>().notNull(),
  model: text('model').notNull(),
  systemPrompt: text('system_prompt').notNull().default(''),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  assistantId: text('assistant_id').references(() => assistants.id, { onDelete: 'set null' }),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
}, (t) => [index('idx_conversations_project').on(t.projectId), index('idx_conversations_assistant').on(t.assistantId), index('idx_conversations_updated').on(t.updatedAt)])

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  role: text('role').notNull(), // 'user' | 'assistant'
  content: text('content').notNull().default(''),
  attachments: text('attachments').notNull().default('[]'), // JSON Attachment[]
  status: text('status').notNull().default('complete'), // complete | streaming | error | stopped
  error: text('error'),
  model: text('model'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  createdAt: integer('created_at').notNull()
}, (t) => [index('idx_messages_conversation').on(t.conversationId, t.createdAt)])

export const comparisons = sqliteTable('comparisons', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  prompt: text('prompt').notNull(),
  systemPrompt: text('system_prompt').notNull().default(''),
  attachments: text('attachments').notNull().default('[]'), // JSON Attachment[]
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  assistantId: text('assistant_id').references(() => assistants.id, { onDelete: 'set null' }),
  createdAt: integer('created_at').notNull()
}, (t) => [index('idx_comparisons_created').on(t.createdAt), index('idx_comparisons_project').on(t.projectId), index('idx_comparisons_assistant').on(t.assistantId)])

export const comparisonResults = sqliteTable('comparison_results', {
  id: text('id').primaryKey(),
  comparisonId: text('comparison_id').notNull().references(() => comparisons.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  provider: text('provider').$type<ProviderId>().notNull(),
  model: text('model').notNull(),
  status: text('status').notNull().default('running'), // running | complete | error | stopped | skipped
  content: text('content').notNull().default(''),
  error: text('error'),
  note: text('note'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  startedAt: integer('started_at'),
  firstTokenAt: integer('first_token_at'),
  endedAt: integer('ended_at')
}, (t) => [index('idx_comparison_results_comparison').on(t.comparisonId, t.position)])

export const usageRecords = sqliteTable('usage_records', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  at: integer('at').notNull(),
  provider: text('provider').$type<ProviderId>().notNull(),
  model: text('model').notNull(),
  conversationId: text('conversation_id'),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0)
})

export const agentSessions = sqliteTable('agent_sessions', {
  id: text('id').primaryKey(),
  agent: text('agent').notNull(),
  mode: text('mode').notNull(), // headless | interactive
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  cwd: text('cwd').notNull(),
  permission: text('permission').notNull(),
  task: text('task').notNull().default(''),
  model: text('model'),
  status: text('status').notNull(), // running | completed | failed | cancelled
  externalId: text('external_id'), // the CLI's own session/thread id (used to continue a conversation)
  command: text('command').notNull().default(''), // display string only, never contains the prompt
  parentId: text('parent_id'),
  startedAt: integer('started_at').notNull(),
  endedAt: integer('ended_at'),
  exitCode: integer('exit_code'),
  error: text('error'),
  resultText: text('result_text'),
  costUsd: real('cost_usd'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  changes: text('changes').notNull().default('[]') // JSON: git status entries after the run (best effort)
}, (t) => [index('idx_agent_sessions_project').on(t.projectId)])

export const agentEvents = sqliteTable('agent_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  sessionId: text('session_id').notNull().references(() => agentSessions.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  at: integer('at').notNull(),
  type: text('type').notNull(),
  data: text('data').notNull()
}, (t) => [index('idx_agent_events_session').on(t.sessionId)])

export const workflows = sqliteTable('workflows', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  mode: text('mode').notNull(), // sequential | parallel
  maxParallel: integer('max_parallel').notNull().default(3),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
}, (t) => [index('idx_workflows_project').on(t.projectId)])

export const workflowSteps = sqliteTable('workflow_steps', {
  id: text('id').primaryKey(),
  workflowId: text('workflow_id').notNull().references(() => workflows.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  name: text('name').notNull(),
  role: text('role').notNull(),
  kind: text('kind').notNull(), // api | agent
  provider: text('provider'), // api steps
  model: text('model'),
  agent: text('agent'), // agent steps
  instructions: text('instructions').notNull().default(''),
  permission: text('permission').notNull().default('read-only'),
  approvedCommands: text('approved_commands').notNull().default('[]'),
  dependsOn: text('depends_on').notNull().default('[]'),
  sharedFiles: text('shared_files').notNull().default('[]'),
  assistantId: text('assistant_id').references(() => assistants.id, { onDelete: 'set null' })
}, (t) => [index('idx_workflow_steps_workflow').on(t.workflowId), index('idx_workflow_steps_assistant').on(t.assistantId)])

export const workflowRuns = sqliteTable('workflow_runs', {
  id: text('id').primaryKey(),
  workflowId: text('workflow_id').references(() => workflows.id, { onDelete: 'set null' }),
  workflowName: text('workflow_name').notNull(),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  projectDir: text('project_dir').notNull(),
  mode: text('mode').notNull(),
  maxParallel: integer('max_parallel').notNull().default(3),
  status: text('status').notNull(), // running | paused | review | completed | failed | cancelled
  startedAt: integer('started_at').notNull(),
  endedAt: integer('ended_at')
}, (t) => [index('idx_workflow_runs_workflow').on(t.workflowId), index('idx_workflow_runs_project').on(t.projectId)])

export const runSteps = sqliteTable('run_steps', {
  id: text('id').primaryKey(),
  runId: text('run_id').notNull().references(() => workflowRuns.id, { onDelete: 'cascade' }),
  stepId: text('step_id').notNull(), // the definition's step id (stable within a run)
  position: integer('position').notNull(),
  name: text('name').notNull(),
  role: text('role').notNull(),
  kind: text('kind').notNull(),
  provider: text('provider'),
  model: text('model'),
  agent: text('agent'),
  instructions: text('instructions').notNull().default(''),
  permission: text('permission').notNull().default('read-only'),
  approvedCommands: text('approved_commands').notNull().default('[]'),
  dependsOn: text('depends_on').notNull().default('[]'),
  sharedFiles: text('shared_files').notNull().default('[]'),
  assistantId: text('assistant_id'), // kept as plain text: a run keeps working even if the assistant is later deleted
  status: text('status').notNull(), // pending | running | review | completed | failed | cancelled | skipped | rejected
  attempt: integer('attempt').notNull().default(0),
  prompt: text('prompt').notNull().default(''),
  output: text('output').notNull().default(''),
  error: text('error'),
  sessionId: text('session_id'), // agent steps: the agent_sessions row holding the full transcript
  startedAt: integer('started_at'),
  endedAt: integer('ended_at'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  costUsd: real('cost_usd'),
  review: text('review') // JSON ReviewState once an agent that can write has finished
}, (t) => [index('idx_run_steps_run').on(t.runId)])

export const workflowEvents = sqliteTable('workflow_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: text('run_id').notNull().references(() => workflowRuns.id, { onDelete: 'cascade' }),
  runStepId: text('run_step_id'),
  at: integer('at').notNull(),
  level: text('level').notNull(), // info | warn | error
  message: text('message').notNull()
}, (t) => [index('idx_workflow_events_run').on(t.runId)])

/** Snapshots of a text file taken before it is overwritten (by the editor, an approved agent change, or a restore). */
export const fileVersions = sqliteTable('file_versions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  path: text('path').notNull(), // relative to the project, forward slashes
  content: text('content').notNull(),
  size: integer('size').notNull(),
  source: text('source').notNull(), // edit | agent | restore
  at: integer('at').notNull()
}, (t) => [index('idx_file_versions_file').on(t.projectId, t.path)])

/** A file in a project that the user (or a workflow) has marked as a deliverable. The file itself stays on disk. */
export const artifacts = sqliteTable('artifacts', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  path: text('path').notNull(),
  kind: text('kind').notNull(), // html | markdown | code | image | pdf | data | other
  source: text('source').notNull(), // user | workflow
  createdAt: integer('created_at').notNull()
}, (t) => [index('idx_artifacts_project').on(t.projectId)])

/** A reusable instruction package (SKILL.md). Global skills apply anywhere; project skills only inside their project. */
export const skills = sqliteTable('skills', {
  id: text('id').primaryKey(),
  name: text('name').notNull(), // slug, e.g. "code-review"
  description: text('description').notNull(),
  body: text('body').notNull().default(''),
  extra: text('extra').notNull().default('{}'), // JSON: unknown front-matter keys kept for lossless export
  resources: text('resources').notNull().default('{}'), // JSON: { "relative/path.md": "text" } supporting files from the skill folder
  scope: text('scope').notNull(), // global | project
  projectId: text('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  source: text('source').notNull(), // user | imported
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
}, (t) => [index('idx_skills_project').on(t.projectId)])

/** A named role with its own instructions, preferred model, capabilities and skills. Local to OmniDesk (not a Gemini Gem or custom GPT). */
export const assistants = sqliteTable('assistants', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  instructions: text('instructions').notNull().default(''),
  provider: text('provider').$type<ProviderId>(),
  model: text('model'),
  allowedTools: text('allowed_tools').notNull().default('[]'), // JSON subset of read-files | write-files | run-commands
  projectAccess: text('project_access').notNull().default('instructions'), // none | instructions | instructions+files
  scope: text('scope').notNull(), // global | project
  projectId: text('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
}, (t) => [index('idx_assistants_project').on(t.projectId)])

export const assistantSkills = sqliteTable('assistant_skills', {
  assistantId: text('assistant_id').notNull().references(() => assistants.id, { onDelete: 'cascade' }),
  skillId: text('skill_id').notNull().references(() => skills.id, { onDelete: 'cascade' })
}, (t) => [primaryKey({ columns: [t.assistantId, t.skillId] })])
