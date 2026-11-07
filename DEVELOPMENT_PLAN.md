# DEVELOPMENT PLAN

Each phase ends with a gate: typecheck, unit tests, Playwright run of touched features, manual look, docs updated, earlier phases re-checked. Nothing is marked done in TASKS.md without evidence.

1. **Foundation** (done) — scaffold, security baseline, typed IPC, SQLite, settings, secrets, projects, shell.
2. **Providers** (done; real-key streaming awaiting your key) — Anthropic/OpenAI/Gemini adapters, key setup + connection test, model lists, streaming chat, history, attachments, stop/regenerate/retry/pin/search/export, usage and errors.
3. **Native mode** (done; sign-in flows awaiting your accounts) — WebContentsView per provider with its own partition, navigation, permissions, downloads, external-browser fallback.
4. **Agent manager** (done; Gemini/Codex success paths awaiting working logins) — Claude Code, Gemini CLI, Codex adapters; discovery, headless runs, PTY terminals, permission levels, cancel, history.
5. **Orchestration** (done; real-CLI workflow runs not yet verified) — workflows (sequential/parallel), worktree isolation, output passing, timeline, retry/pause/cancel, diff review and approve/merge, conflicts.
6. **Files & artifacts** (done) — explorer, viewers/editors, change detection, versions, sandboxed HTML preview, export.
7. **Assistants & skills** (done) — local assistants and SKILL.md skills: CRUD, import/export, scopes, tool → permission caps, project access, use in chat and workflow steps.
8. **Compare** (done; real-provider comparison awaiting your keys) — parallel fan-out to 2–6 models, independent streams, capability checks, history, export, continue-in-chat.
9. **Polish & packaging** (done; unsigned) — security review, start-up and database performance, crash handling and diagnostics, accessibility audit, NSIS installer, smoke test of the installed build.

Verified CLI facts (checked against current docs): Claude Code `-p --output-format stream-json`; Gemini CLI `-p`, `-o stream-json`, `--approval-mode default|auto_edit|yolo|plan`; Codex `exec --json`, `--sandbox read-only|workspace-write|danger-full-access`, `exec resume`.
