# ARCHITECTURE

OmniDesk is an Electron app (electron-vite, React 19, TypeScript, Tailwind v4).

```
src/shared/     contract.ts (zod IPC contract, single source of truth), types.ts
src/main/       index.ts (window, CSP, permissions)
  ipc/register.ts      one `handle()` helper: origin check -> validate input -> run -> validate output
  db/                  schema.ts (drizzle), index.ts (open + migrate)
  services/            audit, settings, secrets, projects, pathGuard (plain factories taking a Db, easy to test)
  providers/           types (ProviderAdapter), anthropic/openai/gemini adapters, registry, stub (tests only)
  services/chat.ts     conversations, streaming lifecycle (abort, persist, usage), regenerate, export
  services/providers.ts  model cache + connection-test state
  native/              platforms.ts (definitions + pure allowlist logic), manager.ts (WebContentsView per provider)
  agents/              types (AgentAdapter), claude/gemini/codex adapters (args + stream parsers), spawn (no-shell launch, discovery, kill-tree)
  services/agents.ts   plan → consent → start, headless + PTY runners, event persistence, cancel, history
src/preload/    exposes window.omni.invoke, onChatEvent, onNativeEvent and onAgentEvent only
src/renderer/   React app: store (zustand), components/ui, components/Shell, features/*
drizzle/        generated SQL migrations (shipped with the app)
tests/unit      vitest, run inside Electron's Node (scripts/test.cjs)
tests/e2e       Playwright _electron against the built app
```

## Adding an IPC channel
1. Add `{ input, output }` zod schemas to `contract`.
2. Add `handle('channel', fn)` in `src/main/ipc/register.ts`.
3. Call it from the renderer with `call('channel', input)`; types are inferred.

## Data
SQLite file `omnidesk.db` in Electron's userData. Schema changes: edit `schema.ts`, run `npm run db:generate`, commit the new SQL.

## Design rules
- Provider-specific behavior lives only in adapters (Phase 2+); the UI reads capabilities.
- Native provider sessions, API chat and coding-agent sessions are separate kinds with separate auth and history.

## Streaming
`chat:send` saves the user message and an empty assistant message, returns immediately, and streams in the background. Deltas are pushed over the single `chat:event` channel; the renderer coalesces them per animation frame, and on a terminal event reloads the persisted message. `chat:stop` aborts the provider request via AbortController.

## Native platforms
`native/manager.ts` creates one `WebContentsView` per provider on first use, in partition `persist:omnidesk-<id>`, and keeps it alive (hidden) when you switch away so chats keep running. The renderer reserves an empty host element, measures it, and sends its bounds (`native:show` / `native:setBounds`); main clamps them to the window. Because a native view always paints above the DOM, banners and dialogs for this workspace live in the strip *above* the host, never over it. State (URL, title, loading, errors, blocked-sign-in hint) flows back over `native:event`.

## Agents
`agents:prepare` builds a `Plan` (adapter args, capability text, warnings, disclosure) and keeps it server-side; `agents:start` takes only the plan id plus the user's confirmation. Headless runs spawn the CLI without a shell, write the task to stdin, and feed stdout line by line to the adapter's `parseLine`, which maps the CLI's own JSON dialect (Claude `stream-json`, Gemini `stream-json`, Codex `--json`) into neutral `AgentEvent`s. Events are stored in `agent_events` and pushed over `agent:event`. Interactive sessions use a PTY (`@lydell/node-pty`) rendered by xterm.js; output is pushed raw, kept in a 200 KB ring for replay, and stored on exit. To add an agent: write an adapter (`headlessArgs`, `interactiveArgs`, `parseLine`, `capabilities`) and register it in `ipc/register.ts`.

## Orchestration
`shared/workflows.ts` holds the definition types, role presets and the pure validator (also used live by the editor). `services/workflows.ts` stores definitions (atomic replace of a workflow and its steps). `orchestrator/engine.ts` turns a definition into a run: `prepareRun` builds a reviewable plan (single-use, 10 min); `startRun` snapshots the steps into `run_steps` so later edits never affect a run. A small scheduler (`tick`) skips steps whose dependencies can never complete, launches ready steps up to the parallel limit, and recomputes run status. API steps stream through the same provider adapters as chat; agent steps go through `AgentsService.startForWorkflow`. Write-capable agent steps run in a worktree (`orchestrator/git.ts`: snapshot via a throwaway index, `worktree add`, commit the result); when they finish the step enters `review`, and `orchestrator/review.ts` lists changed files, detects conflicts against the live project, and applies approved files (serialized per project). Every change emits `workflow:event`; the renderer re-fetches the run.

## Assistants & skills
`shared/skills.ts` parses and serialises SKILL.md (frontmatter + body; unknown fields kept) and holds the limits; `shared/assistants.ts` holds the tool list, the tool → permission-cap mapping and starter templates. `services/assistants.ts` stores skills (with text resources), assistants and the assistant–skill links in SQLite, imports/exports skill folders, and `buildContext` produces the text an assistant adds (instructions + enabled, in-scope skills, within a 40,000-character budget) together with what was skipped. The same `assistantContext` helper (in `ipc/register.ts`) is given to the chat service (system prompt = project instructions if allowed, then assistant text, then the conversation's own prompt) and to the orchestrator (`extraSystem` for API steps, part of the task text for agent steps, with project access applied before anything is attached). The workflow validator receives a lookup of each assistant's cap, so the cap is enforced in the editor, on save, and again at run start.

## Model comparison
`services/compare.ts` stores a comparison and one result row per model (`comparisons`, `comparison_results`). `start` validates (2–6 distinct models, something to send), writes the rows, then `launch`es every pane concurrently: an eligibility check (key present; image support from the cached model list) either marks the pane "not run" or starts `stream`, which reads the adapter's events, keeps the live text in memory (the database copy is saved about once a second), records first-token/end times and tokens, and writes a usage record. The system text comes from the same `chat.systemText` function chat uses. Events travel over `compare:event` (`delta` carries text, `status` means "re-read"); the renderer store coalesces deltas per frame and, because replies and events are ordered, drops buffered deltas when a reload arrives. `continueInChat` calls `chat.importExchange`, which creates a conversation holding that one exchange. Export formats are pure functions in `shared/compare.ts`.

## Packaging, app protocol and diagnostics
`electron-builder.yml` builds a per-user NSIS installer. Only the seven packages the main process really requires at run time are in `dependencies` (AI SDKs, `better-sqlite3`, `drizzle-orm`, `zod`, `node-pty`); everything the renderer uses is bundled by Vite and lives in `devDependencies`. Native modules are unpacked from the asar, migrations are copied to `resources/drizzle` (see `migrationsFolder()`), and fuses harden the binary. Because the file-protocol-privileges fuse is off, the UI is served by `appProtocol.ts` (`omni-app://app/…`): a pure path resolver (no traversal, no dotfiles, exact host) plus a pure origin check used by the IPC layer. `services/logger.ts` writes a bounded, redacted log of errors; `main/index.ts` logs uncaught errors and process crashes, reloads a crashed renderer, and explains a database that cannot be opened. In the renderer, each workspace is lazy-loaded inside an error boundary. `tests/smoke/packaged.spec.ts` verifies the built executable through Chromium's debugging port.

## Files & artifacts
`services/files.ts` is the only place that reads or writes project files for the UI: guarded listing, reads classified as text/image/pdf/binary, size-limited atomic saves with `expectedMtime` change detection, text versions in `file_versions` (snapshotted before saves, approved agent changes and restores), content search, and artifacts (`artifacts` table pointing at files; workflow output is saved under `.omnidesk/artifacts` and excluded from git via `.git/info/exclude`). `services/previews.ts` serves the `omni-preview://<token>/` protocol (one token per project, CSP on every response) and a debounced `fs.watch` that emits `files:event`. The renderer has a CodeMirror 6 editor, a sandboxed `<iframe>` preview, a pdf.js canvas viewer, a JSON tree and a diff-based history panel.
