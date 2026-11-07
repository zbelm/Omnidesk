# TASKS

Status values: **Verified** (run and checked, evidence given), **Built** (implemented, not yet verifiable), **Todo**.

## Phase 1 — Foundation

| Task | Status | How it was verified |
|---|---|---|
| Electron + React + TS scaffold (electron-vite) | Verified | `npm run build` succeeds; app launches in Playwright |
| Renderer isolation (contextIsolation, sandbox, no Node) | Verified | e2e: `require`/`process` undefined, bridge exposes only `invoke` |
| Typed + validated IPC (zod contract) | Verified | e2e: unknown channel and invalid payload rejected; unit: schema rejects bad input |
| Trusted-origin check on every IPC call | Built | Code review only; no test drives a foreign origin yet |
| Strict CSP | Verified | e2e: meta CSP present, no `unsafe-eval`, injected inline script does not run |
| SQLite + drizzle migrations | Verified | unit: migration applies to in-memory DB; e2e: data survives restart |
| Settings (theme, startup workspace, default provider) | Verified | unit + e2e (theme persists across restart) |
| Encrypted secret storage (DPAPI via safeStorage) | Verified | unit: ciphertext only; e2e: renderer can store/delete and never read back; key present after restart |
| Project CRUD, archive, confirmed delete, instructions | Verified | unit + e2e through the real UI |
| Path guard (traversal, prefix, symlink/junction, absolute) | Verified | unit tests |
| Audit log | Verified | unit (delete logged); visible in Settings → Security |
| App shell, nav, collapsible sidebar/right panel, empty states | Verified | e2e + screenshot review |
| Folder picker dialog | Built | Native dialog cannot be driven by Playwright; needs a manual click |
| Windows title-bar overlay | Built | Needs a manual look at the live window |

Not in Phase 1 (honestly absent): provider connection testing (Phase 2), all workspaces marked "not built yet" in the UI, packaging (Phase 9).

## Phase 2 — Providers & chat

| Task | Status | How it was verified |
|---|---|---|
| Adapter interface + Anthropic / OpenAI / Gemini adapters (official SDKs) | Verified (wiring) | Typecheck against the real SDK types; live run hit all three real endpoints with an invalid key and got correct rejections |
| Real streaming + model listing with a valid key | **Built, not verified** | Needs your API key. Run `ANTHROPIC_API_KEY=… npm run test:live` (same for `OPENAI_API_KEY`, `GEMINI_API_KEY`) |
| Key save / replace / remove, honest status (Not connected → Key saved — not tested → Connected / Test failed) | Verified | e2e through the UI (stub provider) |
| Connection test + model list (cached 10 min, refresh on test) | Verified (stub) / Built (real) | e2e + unit with stub; real needs a key |
| Streaming chat pipeline: send, persist, usage, title, stop, regenerate, retry | Verified | 8 unit tests + e2e (stub provider) |
| Friendly error mapping, key-like strings redacted, Gemini JSON unwrapped | Verified | unit tests + live invalid-key responses |
| System instructions per conversation; project instructions as context | Verified | unit (instructions reach the adapter) + e2e |
| Image + text-file attachments with size/type limits and a "Sending N files to <provider>" line | Verified (UI, mapping) / Built (real provider acceptance) | e2e attachment flow; unit tests of each provider's message format. Not yet sent to a real model |
| Disclosure audit entry on every send (counts only, never content) | Verified | unit test |
| Conversations: list, search (title + body), pin, rename, delete, export Markdown | Verified (export dialog is Built) | unit + e2e; the native save dialog needs a manual click |
| Markdown + syntax-highlighted code + copy (no raw HTML injection; Shiki JS engine, no WASM) | Verified | e2e + screenshot |
| Persistence across restart; interrupted streams recovered as "stopped" | Verified | e2e restart test + unit |
| Usage totals per provider | Verified | unit + e2e |

Known gaps: per-model vision support is only known for Anthropic (OpenAI/Gemini report unknown, so no pre-flight warning); Anthropic `max_tokens` is fixed at 8192; no PDF attachments; no context-window trimming; project *files* are not sent (only instructions).

## Phase 3 — Native platform mode

| Task | Status | How it was verified |
|---|---|---|
| Official claude.ai / chatgpt.com / gemini.google.com in `WebContentsView`s inside the window | Verified | Live smoke run: all three real sites loaded (Claude sign-in page, ChatGPT logged-out home, Gemini welcome page) and were captured |
| View bounds follow the host area (resize, sidebar/panel toggle) | Verified | e2e: view bounds within 1 px of the host element; ResizeObserver sync |
| Separate persistent storage per provider (`persist:omnidesk-<id>`) | Verified | e2e: same origin in two partitions, localStorage and cookies not shared; data survives tab switches |
| Provider pages get no bridge, no Node, no preload | Verified | e2e: `window.omni`, `require`, `process` are undefined inside the view |
| Navigation allowlist: off-site links, popups, redirects → OS browser; `file:`/`javascript:`/custom schemes blocked; http never loads in-view | Verified | 11 unit tests + e2e (link, popup, 302 redirect, file: link) |
| Toolbar: back, forward, reload/stop, home, address, open in browser | Verified | e2e against the stand-in server (user-gesture navigation) |
| Permissions: deny by default; clipboard-read / notifications / mic+camera prompt once; clipboard write allowed | Verified (deny path) / Built (prompt dialog) | e2e: clipboard-read, Notification, geolocation all denied and the prompt path recorded. The real native Allow/Deny dialog needs a manual look |
| Load failure → error banner with Retry + open-in-browser | Verified | e2e (nothing listening on the port) + screenshot |
| Sign out & clear (that provider only), audited | Verified | e2e: Claude data wiped, Gemini untouched, audit entries present. Confirmation dialog is Built (skipped in tests) |
| Views hidden when leaving the workspace, kept alive otherwise | Verified | e2e |
| Google "embedded browser" sign-in rejection → banner + "Continue in your browser" | **Built, not verified live** | URL detection is unit-tested; the banner path needs a real Google sign-in attempt (needs your account). No user-agent spoofing or other workaround is attempted |
| Downloads | Built | Uses Electron's default native "Save as" dialog; filenames audited. Needs a manual download to check |
| Real sign-in, Artifacts / Gems / custom GPTs working | **Not verified** | Needs you to sign in. These are the providers' own features inside their own pages |

Known limits: sign-in popups that rely on `window.opener` (some OAuth flows) are loaded in-view rather than as a true popup and may not complete; use "Open in your browser" if one fails. A whole-window screenshot cannot capture native views, so the composited look was checked via the view's own capture plus the bounds test, not a single on-screen screenshot.

## Phase 4 — Agent manager

| Task | Status | How it was verified |
|---|---|---|
| Discovery: PATH lookup, custom path, version, install status for Claude Code / Gemini CLI / Codex | Verified | Live: all three found (2.1.312 / 0.67.0 / 0.167.0); npm `.cmd` shims resolved to `node <entry.js>` and run with no shell. Unit tests for the shim parser |
| Safe launch: no shell, prompt on **stdin** (never in arguments), strict arg validation, env stripped of OmniDesk/Electron internals | Verified | Unit: hostile prompt (`& calc && "x" %PATH% $(whoami)`) arrives as inert text; model/command validators reject shell syntax |
| Headless runs with streaming transcript, status, cost, cancel, error handling, history, multiple sessions | Verified | 12 real-process unit tests (fake agent) + 11 e2e through the UI; **live: real Claude Code read-only run completed ("pong", ~$0.34)** |
| Cancel kills the agent **and everything it started** | Verified | Unit: grandchild process dies after cancel; live: all three real CLIs in a PTY cancelled, no leaked processes |
| Permission levels → real CLI flags, consent screen showing level, capabilities, data leaving the machine, exact command, full prompt | Verified | e2e + unit. Plans are single-use and expire after 10 min; **Full access requires typing `FULL ACCESS`** |
| **Read-only really cannot write** (Claude plan mode) | Verified live | Real Claude run asked to create a file: file not created |
| **Read & write really writes, and the change is detected** | Verified live | Real run created `hello.txt`; `git status` diff reported `?? hello.txt` |
| **Execute allows only approved commands** (Claude) | Verified live | Approved `node --version` ran; unapproved `node -e …writeFileSync` was blocked and wrote nothing |
| Interactive terminals (xterm.js + ConPTY): type, resize, exit, replay after restart | Verified | e2e with fake agent; live: real Claude/Gemini/Codex all render in the PTY and cancel cleanly |
| Follow-up on a finished session (`--resume`, Claude) | Verified (flag path) | Unit + e2e confirm the exact `--resume <id>` is built and shown; not run against real Claude |
| Failure surfaces: Gemini "needs auth" (exit 41), Codex "model not supported", crash with stderr | Verified | Live: real CLIs failed cleanly with readable messages in the transcript |
| Changed-files report (git status diff, best effort) and warnings for non-git folders / concurrent writers | Verified | Unit + e2e |
| Gemini CLI **successful** run | **Not verified** | Not signed in on this PC. Parser written from the CLI's own source; args accepted by the real CLI (it reached its auth check) |
| Codex **successful** run | **Not verified** | Your Codex login rejects every model I tried (`gpt-5.5` default, `gpt-5`, `gpt-5-codex`, …). Parser checked against the real error stream and documented success events |
| Gemini/Codex execute-level allow-lists | **Not verified** | Gemini's `--allowed-tools` is deprecated (best-effort); Codex has no per-command list, the sandbox is the control |
| Codex follow-up (`exec resume … -c sandbox_mode=…`) | **Not verified** | Config-override key taken from docs |

Known limits and things learned:
- **No OS-level sandbox.** OmniDesk relies on each CLI's own permission system. "Full access" removes them entirely.
- Claude Code **always runs its own built-in read-only commands** (e.g. `git status`, `git log`) at every level except where bypassed; the consent text says so.
- A trivial Claude run cost ~$0.34–0.52 because your plugins add ~65k tokens of context to every session. Cost is shown per run.
- Gemini silently downgrades its approval mode in folders it has not seen; OmniDesk passes `--skip-trust` and discloses it.
- Interactive terminals use the third-party pre-built `@lydell/node-pty` (pinned 1.2.0-beta.18) because Microsoft's `node-pty` could not compile here (needs Spectre-mitigated MSVC libs). Your choice; revisit before packaging.
- One automated e2e run accidentally invoked the real Claude once (a read-only prompt in a temp folder) before I pinned all agents to the fake in test setup. Fixed; tests can no longer fall through.
- Real-CLI checks are opt-in: `npm run test:live` (set `LIVE_AGENT_CLAUDE=1` to include the runs that spend tokens).

## Phase 5 — Multi-agent orchestration

| Task | Status | How it was verified |
|---|---|---|
| Workflow builder: steps with role, executor (API model or coding agent), instructions, dependencies, shared files; sequential and parallel; visual top-to-bottom graph | Verified | e2e builds a 3-step workflow through the UI; unit tests for validation, cycle detection, layout levels |
| Validation: cycles, missing deps, duplicate names, sequential must be a chain, **no full access**, API steps can't touch files, shared paths must stay inside the project | Verified | unit + e2e (editor shows why Save/Run are disabled) |
| Run consent: per-step executor, permission, what data is sent, shared files, warnings and blockers (missing agent / missing API key / project not a repo root) | Verified | unit + e2e |
| Outputs passed between steps; exact prompt shown per step; project context built in one place with size limits | Verified | unit (real processes) + e2e ("Exact prompt sent to this step") |
| Parallel scheduling with a limit; fan-in waits for all dependencies; sequential never overlaps | Verified | unit (measured concurrency) + e2e |
| Pause / resume / cancel (cancel kills the agent's whole process tree) / retry (re-runs downstream steps) | Verified | unit + e2e. **Found and fixed a real race**: cancelling while an agent's copy was still being created didn't stop it |
| **Isolation:** write-capable agents work in their own git worktree built from a snapshot of your working tree (including uncommitted work) without touching your index, HEAD or branches | Verified | 18 unit tests against real git |
| **Review before merge:** per-file diff, approve / reject / partial approval; nothing is committed for you; copy and branch removed afterwards | Verified | unit + e2e |
| **Conflict detection:** a file you changed while the agent worked is flagged and skipped unless you explicitly choose to overwrite; two parallel writers on one file → second is flagged; merges serialized per project | Verified | unit + e2e (screenshots reviewed) |
| Binary files exact; CRLF/`autocrlf` handled (no false conflicts, applied files follow your line endings); `.git` and path escapes refused | Verified | unit (this PC has `core.autocrlf=true`, which exposed two real bugs, now fixed) |
| `git init` + baseline commit only after you tick an explicit box | Verified | unit + e2e (nothing touched before consent) |
| Restart recovery: mid-flight steps marked failed, reviews and history persist | Verified | unit + e2e |
| Audit trail: workflow save/start/review/overwrite/gitinit with levels (never content) | Verified | e2e |
| Run against the **real** Claude / Gemini / Codex CLIs | **Not verified** | Only the fake agent and the offline stub API provider were used |
| Real API providers in workflow steps | **Not verified** | Needs your keys (same adapters as chat, which are covered by the live test) |

Known limits: the project folder must be the top level of its git repo for write-capable steps; worktrees contain tracked and un-ignored files only (no `node_modules`, so agents that need to build must install first); Gemini and Codex execute-level limits are as noted in Phase 4; reviewing is per file, not per hunk.

Test notes: unit-test timeout raised to 30s (Windows git is slow when the PC is busy). A full e2e run once showed the agents-terminal tests failing under heavy machine load; they passed alone and in the next full run (45/45).

## Phase 6 — Files & artifacts

| Task | Status | How it was verified |
|---|---|---|
| File explorer with lazy folders, search by name and content; hides `.git`, `node_modules`, `.omnidesk`; path-guarded | Verified | unit (18 tests) + e2e |
| Real code editor (CodeMirror 6) for text/code/Markdown/JSON, Ctrl+S, unsaved indicator, discard prompt | Verified | e2e (typing in the real editor) |
| Markdown: edit / split / preview, live rendering | Verified | e2e + screenshot |
| JSON: collapsible tree, text view, clear error for invalid JSON | Verified | e2e |
| Image preview; PDF preview (pdf.js canvas, first 30 pages); binary and oversize files handled | Verified | e2e (real PNG, minimal PDF) |
| **HTML preview sandbox:** project page runs in `<iframe sandbox="allow-scripts">` served by a custom `omni-preview://` protocol with its own CSP (`connect-src 'none'`, no framing, no forms), per-project unguessable host, traversal / `.git` / `.omnidesk` refused | Verified | unit (protocol) + e2e **inside the frame**: its CSS/JS load, but `fetch` is blocked, `window.top` is blocked, no `omni`/`require`/`process`, navigation attempt blocked |
| Version history: snapshot before every save, before approved agent changes, and before a restore; 30 per file; diff view; restore | Verified | unit + e2e (workflow `beforeApply` hook is wired but covered only by the unit-level snapshot test) |
| Change detection: live watcher; clean open file reloads itself; unsaved edits get a conflict banner; saving over a file that changed on disk needs an explicit Overwrite | Verified | unit (watcher, `CHANGED_ON_DISK`) + e2e |
| Artifacts: mark files, save text/workflow output as `.omnidesk/artifacts/*.md` (kept out of git via `.git/info/exclude`), list, open, remove (never deletes the file), export to a folder without overwriting | Verified | unit + e2e (export uses a test-only env override for the folder dialog) |
| Export a copy of one file; open outside OmniDesk (only documents/pages/images, never executables or scripts) | Verified (policy) / Built (real OS launch, native save dialog) | e2e checks `.exe`/`.ps1`/escapes are refused and the allowed call is made; the OS app launch and native dialogs need a manual click |
| Zip export of a whole project | **Not built** | Export copies files into a folder instead |

Bugs found by the tests and fixed: (1) the app-wide CSP header rule was **overwriting the preview's own CSP** (dropping `connect-src 'none'`) — only the in-frame test could see it, a main-process fetch could not; (2) programmatic reloads/restores marked the editor "Unsaved"; (3) the artifact list didn't refresh when switching tabs.
Known limits: edits are limited to text files up to 2 MB; PDF shows 30 pages; previews allow the page's own scripts (needed for prototypes) but nothing else; version history is text-only.

## Phase 7 — Assistants & skills

What these are (and are not): **local** building blocks that OmniDesk adds to its own API chats and workflow steps. They are not Claude Projects/Skills, ChatGPT GPTs or Gemini Gems, which exist only inside those sites (use Native mode for them).

| Task | Status | How it was verified |
|---|---|---|
| Skills: create/edit/delete SKILL.md-style skills (name, description, instructions) with live validation (lowercase-hyphen names, length limits); global or per-project scope; enable/disable | Verified | unit (parser/serializer round-trip, limits, scope rules) + e2e through the UI |
| Skill import from a folder containing `SKILL.md` (YAML frontmatter; unknown fields kept); text resources imported with limits, binaries and oversize files skipped and reported | Verified | unit + e2e (import → export → same skill back) |
| Skill export to a folder (`SKILL.md` + resources), never overwrites | Verified | unit + e2e (folder dialog replaced by a test-only env override; the native dialog itself needs a manual click) |
| Assistants: name, description, instructions, preferred provider/model, allowed tools (read files / write files / run commands), project access (none / instructions / instructions + files), skills, scope; 8 starter templates | Verified | unit (14 tests) + e2e (create from template, attach skills, edit) |
| Assistant tools become a **permission cap** (read only → read-write → execute; never full access); a workflow step cannot exceed its assistant's cap, enforced in the editor, the validator and at run start | Verified | unit (cap math, validator, run blockers) + e2e (Permission options disabled; clamped) |
| Project access is enforced: "none" drops project instructions and shared files from the request; "instructions" drops files; the run consent warns when shared files will be dropped | Verified | unit (what each request contains) |
| **Live context preview:** shows exactly what the assistant adds to a prompt (instructions + enabled skills, with size and what was skipped) | Verified | e2e |
| Use in chat: pick an assistant per conversation; its model is applied; its text is added to the system prompt after project instructions; a 40,000-character skill budget, with skipped skills listed rather than silently cut | Verified | unit (system prompt contents, budget) + e2e (request seen by the stub provider) |
| Use in workflow steps: optional assistant per step (API and agent steps); its instructions reach the step's exact prompt | Verified | unit + e2e (full run through the UI, prompt compared with and without) |
| Deleting an assistant a workflow step uses is **blocked** with a clear message; deleting a free one clears it from conversations | Verified | unit + e2e |
| Persistence across restart; audit entries for skill/assistant create/update/delete/import/export (names and counts, never content) | Verified | e2e (restart) + unit |
| Skills with scripts or tools that *execute* | **Not built** | Skills are instructions plus reference text only; nothing a skill contains is ever run |
| Zip import/export of skills | **Not built** | Folders only |

Bugs found by the tests and fixed: (1) deleting an assistant still referenced by conversations failed on a foreign key (SQLite `ADD COLUMN` cannot carry `ON DELETE`) — now handled explicitly in one transaction; (2) a `<label>` wrapped several checkboxes, which breaks accessible names — new `FieldGroup` (fieldset + legend) used for the assistant tool/skill lists, the permission radios and the workflow "Waits for" list; (3) hardening: a step in a run you cancelled is now always shown as Cancelled, even if the killed process reports a failure exit first (see the Phase 8 test notes for what actually caused the flaky cancel test).

Known limits: supporting files of a skill are stored and exported but not sent to models (only SKILL.md instructions are); API chat has no tool calling, so "allowed tools" only limits agent steps in workflows; assistants cannot yet be chosen for standalone Agents-screen sessions; the model list for an assistant's preferred model is whatever the provider returned the last time it was fetched.

Test notes: the full suites passed at the end of Phase 7 (145 unit, 66 e2e).

## Phase 8 — Model comparison

One prompt goes to 2–6 models through their own APIs; each answers in its own pane. Nothing is simulated: it uses the same provider adapters, keys and usage records as chat.

| Task | Status | How it was verified |
|---|---|---|
| Fan-out: one prompt (plus optional text/image attachments, system instructions, project instructions, assistant) to 2–6 distinct provider/model pairs, run **in parallel**; every pane streams independently | Verified | unit (a slow model does not hold up fast ones; reading a running pane returns its live text) + e2e (3 panes; two finished and readable while the slow one still streams) |
| Per-pane status, first-token time, total time, tokens in/out, partial text kept on stop/failure | Verified | unit + e2e (metrics shown in the pane and exported) |
| Failure isolation: one provider failing (rate limit, no key, rejected) leaves the others untouched; readable error per pane | Verified | unit + e2e |
| Capability checks **before** sending: no key → "not run"; image attached and the model is known not to accept images → "not run" with the reason (never silently sent the text alone, which would compare different questions); unknown image support → runs with a visible note; flagged in the form before you press Compare | Verified | unit + e2e (stub models with `vision: false`) |
| Stop one pane or all; Retry re-runs only that pane (also after adding a missing key) | Verified | unit + e2e (other panes' metrics unchanged after a retry) |
| Same system text as chat (project instructions → assistant → your own text), built by one shared function | Verified | unit + e2e (reply echoes the system length) |
| History: comparisons are saved (prompt, settings, every answer), listed, reopened after a restart, deleted (stops anything running); "Use as new comparison" pre-fills prompt, context and models (attachments are not carried over) | Verified | unit + e2e (restart) |
| **Continue in chat:** one answer becomes a normal conversation with the same model, system text, project and assistant; the next message continues from that answer | Verified | unit (the follow-up request really contains the earlier exchange) + e2e |
| Export to Markdown (summary table + each answer, safe code fences) and JSON (results with timings); attachment contents are never exported | Verified | unit (pure functions) + e2e (files written through a test-only folder override; the native save dialog needs a manual click) |
| Disclosure and audit: the form says which providers will receive the prompt; audit records models, attachment counts and sizes, never content | Verified | unit + e2e |
| Usage records: every pane counts toward the usage summary | Verified | unit |
| Compare against the **real** providers | **Not verified** | Only the offline stub provider and fake adapters were used; needs your keys (same adapters as chat) |
| Cost estimates | **Not built** | No pricing data is bundled; showing a made-up price would be worse than none |
| Multi-turn comparison (follow-up questions to all models at once) | **Not built** | Single prompt per comparison; use Continue in chat on one answer, or "Use as new comparison" |
| Comparing coding agents or native sites side by side | **Not built** | API models only |

Bugs found while building and fixed: (1) while one pane finished, reloading the comparison could replace another pane's streaming text with an older saved copy and then append new text twice — the service now returns the live text of running panes and the screen drops buffered deltas when a reload arrives; (2) the "Add model" button could add a slot before that provider's models had loaded.

Test notes: the **fake agent's `SLEEP`/`CHILD` modes could exit by themselves** (an unresolved promise does not keep Node alive), so the "cancel stops a running agent" workflow test failed intermittently — worst when the machine was busy. That was a fixture bug, not an engine bug; the fixture now holds a real timer. An earlier note in this file blaming a cancel race was only partly right (the engine hardening above is still correct). The stub provider now lists a second, text-only model per provider and supports `FAIL@<provider>` / `SLOW@<provider>`. Full suites at the end of Phase 8: 161 unit, 73 e2e. Playwright tests run against the **built** app, so run `npm run build` (or `npm run e2e`) after changing source.

Known limits: all panes of one comparison start at once (no queueing), so six models means six simultaneous requests and your providers' rate limits apply; a model's image support comes from the provider's model list and may be unknown; stopped/partial answers can be continued in chat but are marked partial in exports.

## Phase 9 — Polish, security review, packaging

| Task | Status | How it was verified |
|---|---|---|
| **Windows installer (NSIS, per-user)** built with electron-builder: `OmniDesk-Setup-0.1.0.exe` (124 MB), icon generated by `scripts/make-icon.cjs`, SQL migrations shipped as a resource, native modules (`better-sqlite3`, `node-pty`) unpacked from the asar | Verified | built; installed silently into a folder; ran; uninstalled |
| **Installed-app smoke test** (`npm run smoke`, `tests/smoke/packaged.spec.ts`): the real hardened `OmniDesk.exe` — window renders, isolation and CSP, SQLite + all migrations, Windows DPAPI key storage, the native PTY module (an interactive agent terminal), path guard, sandboxed preview with the network blocked, restart persistence, diagnostic log | Verified | 7/7 against the unpacked build and against the **installed** copy |
| Clean uninstall: registry entry, files and shortcuts removed; your data folder is kept | Verified | checked after the silent uninstall |
| **Electron fuses** on the packaged binary: no Run-as-Node, no Node inspector flags or `NODE_OPTIONS`, cookies encrypted, ASAR integrity checked, app loads only from the asar, no extra `file://` privileges | Verified | `@electron/fuses read` on the built exe; the smoke test runs against it |
| **UI served from a private `omni-app://` protocol** instead of `file://` (needed once the file-privileges fuse is off — the first packaged build showed a **blank window**, found by the smoke test); traversal, encoded `..`, dotfiles, other hosts refused; only that origin (or the dev server) may call the IPC | Verified | unit (path/origin rules) + e2e (served assets, traversal 404, dotfile 404) + smoke |
| Package size: renderer-only libraries moved to `devDependencies` (they are bundled by Vite anyway), other-OS SQLite binaries, sources, maps and typings excluded | Verified | app.asar 200 MB → 57 MB |
| **Start-up**: workspace views load on demand; entry script 3.8 MB → 0.6 MB; DOM ready ≈ 750 → 300 ms, JS heap 17 → 10 MB (dev build, busy PC); installed app shows its window in ≈ 1.7 s cold / 0.8 s warm | Verified (measured, noisy machine) | timed runs before/after; smoke test |
| **Database indexes** on every foreign key and hot lookup (21), so lists, history and cascade deletes do not scan whole tables | Verified | unit (query plans use indexes; every FK column is indexed; 20,000-message conversation deletes in well under a second) |
| **Diagnostic log** (`userData/logs/omnidesk.log`, 1 MB + one older file): uncaught errors, renderer crashes, IPC failures (channel + message only); keys and tokens redacted; never prompts/answers/files; "Open log folder" in Settings → Security | Verified | unit (redaction, rotation, never throws) + e2e (secret removed, prompt text absent) + smoke |
| **Crash containment:** a broken screen shows "Something went wrong" with Reload while the sidebar and other screens keep working; renderer process crash reloads the UI (up to 3 times a minute); an unopenable database shows an explanation instead of a blank window and changes nothing | Verified (boundary, log) / Built (renderer-crash reload, DB dialog) | e2e deliberately crashes a screen and recovers; the other two paths need a manual fault injection |
| **Accessibility audit** (axe-core, WCAG 2.0/2.1 A+AA) of every screen in dark and light, empty and in use (chat, comparison results, dialogs, workflow editor): found and fixed **insufficient contrast** of secondary text and of the light theme's success/warning/error/accent colours | Verified (automated) | e2e, 0 violations in both themes |
| Narrow-window layout: comparison panes no longer collapse to one-letter columns at the minimum 1000×640 window; toolbar buttons no longer wrap; the side panel starts closed on narrow windows; stale placeholder text removed | Verified | screenshots before/after |
| **Security review** against the Electron checklist and a dependency audit | Done — see SECURITY.md | `npm audit --omit=dev`: 0 vulnerabilities; the 10 moderate findings are build tools (esbuild in drizzle-kit, minimatch) that are not shipped |
| Code signing | **Not done** | No certificate. Windows SmartScreen will warn "unknown publisher" until the installer is signed |
| Auto-update | **Not built** | Install a newer setup over the old one; data is kept |
| macOS / Linux builds | **Not built** | Windows-first by design; the code has no Windows-only assumptions beyond the installer and `taskkill` |
| Manual screen-reader and keyboard-only pass | **Not done** | Only the automated audit above |
| Real provider keys, real sign-ins, real CLI workflow runs | **Not verified** | Unchanged: needs your accounts (see earlier phases) |

Bugs found by this phase's tests and fixed: (1) the first installed build opened a **blank window** (see the protocol row above); (2) secondary text failed contrast in both themes; (3) the database had no indexes beyond primary keys; (4) comparison panes were unreadable in a narrow window; (5) the Settings "context panel" still said features would "land" in later phases.

Test notes: Playwright's Electron driver cannot attach to the hardened build (the Node inspector is deliberately off) and its generic CDP attach stalls on Electron, so the smoke test drives the renderer through a small CDP client. axe's own Playwright wrapper needs a second window, so axe-core is injected directly. Playwright restarts its worker after a failing test and test data lives in per-worker temp folders, so one failure can cascade into later tests; read the first failure. Final suites: 175 unit, 82 e2e, 7 smoke.

Release checklist: `npm run build:win` → `release/OmniDesk-Setup-<version>.exe`; `npm run pack` → `release/win-unpacked/`; `OMNIDESK_EXE=<path to OmniDesk.exe> npm run smoke`.

## Upcoming
- Nothing planned. Open items are the "not verified / not done" rows above (real keys and accounts, code signing, manual accessibility pass).

## Known notes
- `better-sqlite3` is rebuilt for Electron's ABI, so unit tests run inside Electron's Node (`scripts/test.cjs`).
- `postinstall` rebuilds only `better-sqlite3`. PTY comes pre-built (`@lydell/node-pty`). If you ever build Microsoft's `node-pty` yourself on Windows: unset `NoDefaultCurrentDirectoryInExePath` and install the Spectre-mitigated libs.
- Gemini CLI 0.67.0 is installed but not signed in; Codex 0.167.0 is signed in but its default model is unsupported for your account (see Phase 4).
