# OmniDesk

**One Workspace. Every Intelligence.** A Windows-first desktop workspace for provider APIs, coding agents, and shared projects.

## Status
All nine planned phases are done, and a Windows installer builds and passes a smoke test when installed (it is **not code-signed**, so SmartScreen will warn). What works: side-by-side model comparison with export and continue-in-chat, multi-step workflows with isolated copies and reviewed merging, a file workspace with editors, sandboxed previews and version history, and local assistants and SKILL.md skills usable in chat and workflow steps, plus the app shell, projects, settings, encrypted key storage, audit log, and API chat for Anthropic / OpenAI / Gemini (streaming, attachments, history), the official Claude / ChatGPT / Gemini sites in isolated sessions, and local coding agents (Claude Code, Gemini CLI, Codex) with permission levels, consent, streaming transcripts and terminals. Real-provider streaming, real sign-ins and successful Gemini/Codex runs still need your keys/accounts to verify (see TASKS.md). Assistants and skills are local to OmniDesk (they are not ChatGPT GPTs, Gemini Gems or Claude Skills). Comparison runs through the same provider APIs as chat, so it needs your keys to verify against real providers. See [TASKS.md](TASKS.md) for exactly what is verified.

## Develop
```bash
npm install        # also rebuilds better-sqlite3 for Electron
npm run dev        # run the app
npm run typecheck
npm test           # unit tests (inside Electron's Node)
npm run e2e        # builds, then drives the real app with Playwright (offline stub provider)
npm run e2e:live-native  # loads the real claude.ai / chatgpt.com / gemini.google.com (internet, no credentials)
npm run pack       # unpacked app in release/win-unpacked (fast way to check packaging)
npm run build:win  # installer: release/OmniDesk-Setup-<version>.exe (per-user, no admin rights needed)
npm run smoke      # smoke-tests the packaged app: OMNIDESK_EXE=<path to OmniDesk.exe> (default: release/win-unpacked)
npm run test:live  # (LIVE_AGENT_CLAUDE=1 also runs real Claude Code tasks that spend a few cents)
# hits the real provider endpoints; set ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY for full checks
```

Requires Node 22+, Windows build tools for native modules. Project lives outside OneDrive on purpose (node_modules and native builds do not get along with sync).

Docs: [ARCHITECTURE.md](ARCHITECTURE.md) · [SECURITY.md](SECURITY.md) · [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md) · [TASKS.md](TASKS.md)
