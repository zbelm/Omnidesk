# SECURITY

## Implemented (Phase 1)
- **Renderer:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`. The window never navigates away or opens child windows; external links go to the OS browser.
- **Bridge:** the preload exposes one function, `invoke`, restricted to channels listed in `src/shared/contract.ts`.
- **IPC:** main validates every payload with zod, validates every output, and rejects calls from any frame that is not the app's own origin.
- **CSP:** strict policy (`script-src 'self'`, no `unsafe-eval`, `object-src 'none'`). Baked into the HTML at build time because header-based CSP does not apply to `file://`. Dev uses a relaxed header CSP for Vite HMR only.
- **Permissions:** all browser permission requests from the app window are denied.
- **Secrets:** API keys are encrypted with Electron `safeStorage` (Windows DPAPI) and stored as ciphertext. If encryption is unavailable, storing is refused (never plaintext). The renderer can set, delete and ask "is one configured", never read.
- **Filesystem:** project file access goes through `resolveInside`, which resolves symlinks/junctions and rejects traversal, absolute paths and sibling-prefix tricks.
- **Audit:** sensitive actions are recorded; secret values are never logged.
- **Deleting a project** removes only the OmniDesk record, never files on disk.

## Implemented (Phase 2)
- **Network:** the only outbound calls are from the main process, using the official SDKs, to the provider you selected. The renderer cannot make network requests (CSP `connect-src 'self'`).
- **Keys** are read from encrypted storage only at call time in main; they are never returned over IPC, logged, or included in error messages (key-like strings are redacted from provider errors).
- **Disclosure:** the composer states what is being sent ("Sending N files to <provider>", "Project instructions … are sent to <provider>"), and every send writes an audit entry with counts only, never message content.
- **Rendered model output:** Markdown is rendered without raw HTML; code highlighting is built as React elements (no `innerHTML`); external links open in the OS browser; remote images are blocked by CSP.
- **Test seam:** `OMNIDESK_E2E=1` swaps in an offline stub provider for automated tests. It is not reachable in a normal run unless that environment variable is set.

## Implemented (Phase 3)
- **Isolation:** each provider view uses its own persistent partition, `sandbox: true`, `contextIsolation: true`, no Node, and **no preload**, so provider pages have no path to OmniDesk's IPC, files or keys. Verified by test.
- **Navigation allowlist:** top-level navigation (links, redirects, `window.open`) stays in the view only for the provider's own hosts plus the sign-in identity providers (Google, Apple, Microsoft). Other web URLs go to the OS browser; non-web schemes are blocked. http is never loaded in-view.
- **Only http(s) can reach the OS** (`isSafeExternal`), so a page cannot launch `file:`, `ms-msdt:` or custom-protocol handlers.
- **Permissions:** denied by default for each provider session. Clipboard-read, notifications and camera/microphone ask once through a native dialog the page cannot reach; clipboard-write is allowed so copy buttons work.
- **No credential handling:** OmniDesk never reads, counts, exports or injects cookies, tokens or passwords. "Sign out & clear" only wipes that provider's own storage.
- **No `<webview>`:** attaching one is blocked for every web contents.
- **No disguise:** the default user agent is untouched; if a provider refuses embedded browsers, the app says so and hands off to your browser.
- **Test seam:** `OMNIDESK_E2E=1` (with `OMNIDESK_E2E_NATIVE_URLS`) allows local http stand-ins and replaces blocking dialogs/OS calls with recorders. Not active in a normal run.

## Implemented (Phase 4: coding agents)
- **Consent before anything runs:** every run is first *prepared* into a single-use plan (10-minute expiry) that shows the permission level, what it allows, the data that will leave this machine, the exact command and the full prompt. The renderer cannot alter the command between review and start. **Full access additionally requires typing `FULL ACCESS`.**
- **No shell, no injection path:** agents are spawned with `shell: false`; npm `.cmd` shims are resolved to `node <entry.js>`. The task text goes to **stdin**, never into arguments. Model names and approved commands are validated against strict patterns (no quotes, pipes, `&`, `$()`, redirects).
- **Permission levels use each CLI's own controls** (Claude plan / acceptEdits / allow-list / bypass; Gemini plan / auto_edit / yolo; Codex read-only / workspace-write / bypass). Verified live for Claude (read-only can't write, read-write writes, execute blocks unapproved commands).
- **Working directory** is the project folder (real path); interactive sign-in terminals use a neutral folder under app data.
- **Separate credentials:** agents use their own logins. OmniDesk never passes its stored API keys to them, and strips `OMNIDESK_*` / `ELECTRON_*` from their environment.
- **Process control:** cancel kills the whole process tree (`taskkill /T`); all sessions are killed on quit; sessions left running by a crash are closed out on next start. At most 8 run at once.
- **Audit:** every start (agent, mode, level, folder, number of approved commands), cancel and finish is logged.
- **Third-party native code:** interactive terminals use the pre-built `@lydell/node-pty` fork (pinned exact version, a beta) instead of Microsoft's `node-pty`, which could not be compiled on this machine. Chosen by the user; reassess before shipping.

## Implemented (Phase 5: orchestration)
- **Consent for the whole run:** before a workflow starts, you review every step's executor, permission level, the data each step sends to its provider, shared files, and warnings. Plans are single-use and expire; blockers (missing agent, missing key, unsafe project layout) prevent starting.
- **Isolation by default for anything that can write:** write-capable agent steps run in their own git worktree created from a snapshot of your working tree (built with a throwaway index, so your HEAD, index and branches are untouched). Nothing reaches your project until you approve it file by file.
- **No silent overwrites:** at apply time each file is compared with what the agent started from. If your copy changed, the file is skipped and flagged; it is overwritten only if you explicitly tick "Overwrite my version". Merges into a project are serialized, writes are atomic (temp file + rename), `.git` and path escapes are refused, and nothing is ever committed on your behalf.
- **No full access in workflows:** the highest level a workflow can use is "execute approved commands". Full access remains a manual, typed-confirmation action in a terminal session.
- **Git initialisation needs consent:** OmniDesk only runs `git init` + a baseline commit in a folder after you tick an explicit box.
- **Audit:** workflow saves, run starts (with each step's agent and level), reviews (counts), overwrites and cancellations are logged; content is never logged.

## Implemented (Phase 6: files & previews)
- **Sandboxed HTML preview:** a project's page runs in an `<iframe sandbox="allow-scripts">` (opaque origin: no access to OmniDesk's page, no popups, no forms, no top navigation) loaded from a private `omni-preview://` protocol. Every response carries its own CSP (`default-src 'self'`, `connect-src 'none'`, `frame-src 'none'`, `form-action 'none'`), so previewed code can run but cannot call the network. Each project has its own unguessable host, so a page cannot address another project's files; `..`, `.git` and `.omnidesk` are refused. The app's own CSP rule deliberately skips this scheme. Verified from inside a real frame.
- **No bridge for previews:** frames have no preload, and the main-process IPC rejects any frame that is not the app's own page.
- **File access stays guarded:** every list/read/write/search/export goes through the symlink-aware path guard, `.git` is never readable or writable, saves are atomic and size-limited, and saving over a file that changed on disk requires an explicit overwrite.
- **Opening outside OmniDesk is allow-listed** (documents, pages, images only; never `.exe`, `.ps1`, `.bat`, scripts), and artifact removal never deletes the file.
- **Version history** keeps the previous text of a file whenever it is replaced (including by an approved agent change), so mistakes are recoverable.

## Implemented (Phase 7: assistants & skills)
- **Skills are text, never code:** a skill is Markdown instructions plus optional reference text. Nothing in a skill is executed, and imported binaries are skipped. Import is capped (20 files, 200 KB per file, 600 KB total) and path-checked; export never overwrites.
- **An assistant can only narrow permissions:** its allowed tools map to a permission cap (never "full access"). A workflow step cannot be set above its assistant's cap, and the cap is re-checked when the run starts, so editing an assistant afterwards cannot widen a saved workflow.
- **Project access is enforced in the main process**, not by the UI: with "none" or "instructions" the project's files are not attached to the request, and consent says so.
- **You can see what is added:** the assistant editor previews exactly what it adds to a prompt, and the consent and "exact prompt" views show it for workflows. Disabled or out-of-scope skills are listed as skipped, never injected silently. Skill text is capped at 40,000 characters per request.
- **Audit** records create/update/delete/import/export with names and counts, never content.
- A skill you import is as trusted as any text you paste into a prompt: it can instruct a model, and an agent step with write or execute permission may act on those instructions. The permission level and review screen still apply.

## Implemented (Phase 8: model comparison)
- **You see who gets your data:** the form lists the providers that will receive the prompt (and the number and size of attached files) before you press Compare; models with no key are marked and never called.
- **Same keys, same path:** requests go through the existing provider adapters in the main process; keys never reach the renderer. Panes have no tools, no file access and no way to run anything.
- **Images are never dropped silently:** a model that cannot accept an attached image is not run, so you never compare answers to different questions.
- **Audit** records the models, attachment counts and sizes, exports and "continue in chat" actions, never prompts or answers.
- Comparisons (prompts, answers, attachments) are stored as plain text in the local database, like chat history. Deleting a comparison deletes them. Exports contain prompt and answers but not attachment contents.

## Phase 9 security review (Electron checklist)

| Check | Result |
|---|---|
| Context isolation, sandbox, no Node in the renderer, `webSecurity` on, no insecure content | Yes for the app window; provider views have no preload at all. Verified in e2e and in the installed build |
| Content-Security-Policy | Baked into `index.html` and also sent as a header; `script-src 'self'` (no inline, no eval — verified against the installed build), `connect-src 'self'`, `frame-src omni-preview:` only |
| Load the UI from a local origin | **Changed:** from `file://` to a private `omni-app://app/` protocol with path validation; the "file protocol extra privileges" fuse is off |
| Electron fuses | RunAsNode off, NODE_OPTIONS and `--inspect` off, cookie encryption on, ASAR integrity on, only-load-from-asar on |
| IPC | Every channel has a zod input and output schema; the sender frame must be the app origin (now a tested function, previously only exercised implicitly); no channel returns a secret; failures are logged as channel + message only |
| Navigation and new windows | App window: `will-navigate`, `will-redirect` and window-open are blocked (http/https go to the OS browser); provider views have their own allow-lists; `<webview>` is refused everywhere |
| Permissions | Default session denies every request **and** every synchronous check; provider views only allow sanitized clipboard writes and ask before anything else |
| Secrets | DPAPI via `safeStorage`; ciphertext only in the database; verified in the installed build that keys decrypt after a restart and never reach the renderer; logs redact `sk-…`, `AIza…`, bearer tokens and `key=value` secrets |
| Agent processes | Started without a shell; the child environment drops `OMNIDESK_*`/`ELECTRON_*` and never receives provider keys |
| Dependencies | `npm audit --omit=dev`: 0 known vulnerabilities. Renderer libraries are bundled, not shipped as `node_modules` |
| Crash handling | Uncaught exceptions and renderer/child process crashes are logged, not silently ignored; an unopenable database stops with an explanation and changes nothing |
| Unsigned installer | The installer and executable are **not code-signed** (no certificate), so Windows SmartScreen shows "unknown publisher". Sign before distributing |
| Remote debugging | The packaged app accepts Chromium's `--remote-debugging-port` switch on its command line (the smoke test relies on it). It is a local, user-started option, not a network service, but anyone who can start the app with that switch can drive its window; the Node inspector is disabled |
| Auto-update | None. Nothing is downloaded or executed after installation |

## Planned (see DEVELOPMENT_PLAN.md)

## Known limitations
- A previewed page may run its own scripts (prototypes need that). It cannot reach the network or OmniDesk, but it can use CPU and draw anything inside its frame, so only preview projects you trust to at least not be abusive.
- File history is stored as plain text in the local database, like attachments.
- **There is no operating-system sandbox around agents.** Read-only/read-write/execute are enforced by the agent CLI itself. A bug in a CLI, or "Full access", means the agent can do whatever your Windows account can. Run risky tasks in a disposable folder, ideally a git repo.
- Claude Code always runs its own built-in read-only commands without asking (shown on the consent screen).
- Standalone agent sessions (Agents screen) still run in the project folder directly. Isolation and review apply to workflow steps.
- Read-only agent steps in a workflow work directly in your project (they cannot change it, but they are only as safe as the CLI's plan mode).
- Worktrees live under the app data folder until reviewed; a crash leaves them there until the run is deleted.
- Review is per file, not per hunk, and the mapping from approved files to your project assumes the folder is the top level of its git repository.
- Gemini's `--allowed-tools` is deprecated, so its execute-level allow-list is best-effort; Codex has no per-command list.
- The Allow/Deny permission dialog and the sign-out confirmation are native dialogs that automated tests skip; they need a manual check.
- The identity-provider hosts (e.g. accounts.google.com) are allowed for all three providers' views, not only the one that needs them.
- DevTools remain available in the packaged app (useful for support). With context isolation, the window's own `window.omni` bridge is the only privileged surface, and it is as capable as the UI itself.
- Attachment content is stored in the local SQLite database in plain form (only API keys are encrypted).
