# OpenBot product and engineering context

**0.1.159 · 26 December 2026** · [PR #35](https://github.com/TrashCan-Design/OpenBot/pull/35)
from `release/0.1.159` into `codex/windows-installer`. The application checkpoint
is `d0d5fcfee` on top of merged PR #34 (`c27f431e6`). Read the [maintainer
handoff](handoff.txt) and [working agreement](inference.txt) before making changes.
Use Git and the workflow files to check the current branch, build and publication state.

## Where work happens

OpenBot runs a team of agents. Each bot has tasks, a model connection, permissions,
tools and a choice of computer. The server owns the conversation, approval queue,
credentials, provider sessions, recurring jobs and usage records. The desktop app can
run the server locally or pair to a separate server. A paired phone can disconnect
while the server continues working. A Linux computer reached over SSH supplies a
desktop for the bot. Running that desktop alone cannot keep a sleeping laptop's
embedded server active. See the [deployment guide](long.txt) and [VPS setup](docs/byo-vps.md).

| Follow a request through | Start here | What to check |
| --- | --- | --- |
| Renderer and startup | `src/state/store.tsx`, `src/lib/usage-snapshot.ts` | Chat can render before instance and config readiness. Replay intervening live changes without resurrecting deleted entries. |
| Conversation | `server/index.ts`, `server/store.ts`, `server/host/task-completion.ts` | Resolve user, task, workspace, permissions and evidence of completion. Respect interruptions and pending actions. |
| Model and tools | `server/drivers/`, `server/mcp-gate.ts`, `server/tool-list-budget.ts` | Verify the actual driver, selected tools, argument schema and approval identity after discovery. |
| Usage | `server/drivers/codex-turn-usage.ts`, `server/usage-trace/`, `src/lib/usage.ts` | Preserve native thread totals and separate cumulative input, current context, cached input and output. |
| Computer and browser | `src/components/ComputerPanel.tsx`, `server/shared-vps-gateway.ts`, `server/browser-intent.ts` | Require the right desktop, profile, fresh observation and control lease. |
| Desktop and mobile clients | `electron/`, `companion/`, `android/`, `shared/` | Preserve pairing identity, scoped access, viewer generation and reconnect behavior. |

## Product decisions from the earlier brief

1. Keep the desktop connection tied to the effective computer and task. A model
   change alone should preserve an unchanged target. Recheck permission when it changes.
2. Use Cua on the intended foreground window. Verify focus and the result of typing.
   The assigned desktop browser is normally Qutebrowser. Keep explicit Firefox and
   the controlled fallback described in [native contracts](final.txt).
3. Keep observations available for the work. The user chooses when to share a
   screenshot in conversation. Do not append an automatic final screen message.
4. Keep intermediate narration and tool progress in expandable **Thinking** activity.
   Leave the final answer, user questions and approvals accessible.
5. The Windows unread indicator uses a blue taskbar overlay. Windows places it.
   Clear it when there are no unread conversations. Other platforms use native badges.
6. A first VPS selection defaults to shared when the bot has no prior VPS settings.
   Preserve saved per-bot assignments. Per-bot desktops start at 4 GiB. Shared desktops
   can use 6 GiB with 1.5 GiB host headroom. See [control and recovery](docs/verification/shared-vps-desktop.md).
7. Reuse the Grok Bot importer in Settings and Templates. A public link supplies
   a description. A full export supplies private content for preview and import.
   Preserve the manual path and check `src/components/GrokImportBox.test.ts`.

## Maintaining this release

Use the [regression map](problem.md), [isolated verification recipes](docs/verification/README.md)
and [upstream review log](docs/upstream-sync.md). The latest round covers observable
Codex search, usage on resume, tool catalogs, desktop readiness and startup.
The [handoff](handoff.txt) separates local results from platform checks still unproven.
Report additional bugs for approval before changing them. Preserve retained compatibility
names, notices, user data and the exclusions in section 8 of the handoff.

## Archive · 10 November 2026 · PRs #7 and #9

This excerpt records the sandbox comparison for 0.1.139. Its environment, failures,
patch names and verification limits describe that run only. The full briefing
and original design requests are available with `git show d0d5fcfee:context.md`.

### 5.1 CI analysis of PR #7 (run 42400277028, 18:39 UTC, 16 Vitest shards failed)
Four called-out suites were reproduced on both main and PR #7. The same 14 tests failed on both, so none came from Shared VPS Desktop:

server/routine-cron.e2e.test.ts (1): stale branding. The test expected "OpenMausBot starts", the app says "OpenBot starts" (server/routine-requests.ts).
server/group-local-vm.e2e.test.ts (6): PUT /api/config answers "Boat is unavailable in OpenBot"; tests still select a hosted Boat computer. Retired hosted cloud. Still open.
server/computer-engine-removal.e2e.test.ts (4): tests expect bots moved to a computer: "cloud" destination that no longer exists. Retired hosted cloud. Still open.
server/devs-reports.e2e.test.ts (3): createDevsReports({ enabled: false }) was hard-coded in server/index.ts by the fork refactor, so no report is ever sent. Other failures later fixed (all also failing on main): scripts/testing/analytics-docs.test.ts (2), scripts/testing/key-readback.e2e.test.ts (1, the retired box/Boat credential), server/engine-homes/box.linux.test.ts (1, reproduced with bubblewrap; the test's own cat error message echoed Bob's path). The other 12 or so shards' failure lists were never seen. docs/ci-failure-audit.md also records a larger set (retired Boat/cloud tests, stale OpenMausBot text, analytics opt-in expectations, retained-feature suites such as concurrent writes, viewport resize, coordination e2e).
### 5.2 Merge into the installer branch (local only, then delivered as a patch)
PR #7 head merged into codex/windows-installer with no conflicts. Installer workflow files (package-win.yml, windows-release.mjs, package.json) were untouched by the merge.
Local merge commit 78f596ee, change commit 4017d8d4. Patch openbot-0.1.139.patch is against installer tip 528f883; applying it produced a tree byte-identical to the tested one (272 files: 8 added, 16 deleted, 248 modified).
### 5.3 Changes in that patch
Version bumped to 0.1.139.
@devs bug-report feature retired: deleted server/devs-report-send.ts, server/devs-report.ts, server/host/devs-reports.ts, server/devs-reports.e2e.test.ts, server/drivers/agents-devs-tools.ts (the report_bug tool), shared/devs-mention.ts, shared/devs-report-status.ts, src/components/BugReportNote.tsx, server/recent-log.ts, and their tests (16 files). Wiring removed from server/index.ts, server/drivers/agents-call.ts, src/lib/mentions.ts, shared/wire.ts, src/state/store.tsx, GroupView.tsx, RichMessageRow.tsx, StatusActivityRow.tsx, MentionMenu.tsx, scripts/control-omb.ts, scripts/ci-scope.mjs, scripts/testing/vitest-shard-weights.json. Locale keys devs.report.*, composer.mention.devs*, server.reports.* removed from all locales and hashes re-recorded; user docs for @devs removed from apps/docs/.../troubleshooting/index.mdx and docs/security-review.md. The OMB_BUG_REPORT_URL handling went away with the sender.
Branding: display name "OpenMausBot" replaced by "OpenBot" in tests, fixtures, docs-site pages and macOS speech-helper text. Seven test files where the old name is deliberate were left alone. Identifiers (openmausbot data directories, OMB_* env vars, package scopes, Docker image names, the plain word "MausBot" in legacy tests) and upstream URLs were deliberately not renamed.
Test fixes: routine-cron stale branding; key-readback.e2e no longer expects the box credential or the GET /sandboxes call; analytics-docs Events-table test removed and the docs-site analytics page synced to docs/analytics.md; server-lines tests rewritten to use server.runs.didNotFinishWhy.
docs/ci-failure-audit.md extended with a section on this work.
### 5.4 Follow-up patches after the user ran CI on PR #9
Run on 063ed1c: scripts/ci-workflow.test.ts failed at line 147 because it expected the literal entry.sha512 in the workflow step "Verify installer and update feed", while the step now delegates to node scripts/windows-release.mjs validate release (which does verify the feed's sha512, size, version and path). The test was stale. Commit 892e52c5 on PR #9 fixed the expectations; ci-workflow, ci-scope, windows-release and package-win-workflow tests passed (232 tests). The assistant had missed this by not running that test.
fix-lint-analytics-docs.patch / analytics-docs.test.ts: removed the unused sentEvents and eventRows helpers (and the execFileSync import) that caused two oxlint warnings in scripts/testing/analytics-docs.test.ts. Lint then reported 0 warnings.
fix-ci-round2.patch / fix-ci-round2-files.zip (54 files):
Reverted cloudflare/control-plane/test/highlevel.test.ts to the original text. The branding replacement had changed two expected strings to "OpenBot" while the worker (cloudflare/control-plane/src/highlevel.ts) still says "OpenMausBot", failing 2 of 143 control-plane tests. After the revert, 143 of 143 pass.
Reverted 53 other test files whose only change was the branding replacement and that could not be run in the sandbox (e2e and Electron node tests, which time out there).
server/engine-homes/box.linux.test.ts: added 2>/dev/null to the cat of Bob's session file so the error text does not print his path. The assertion is unchanged and stays strict. The test passes with bubblewrap installed.
Deliverables created for the user: openbot-0.1.139.patch, openbot-0.1.139-upload-pack.zip (three upload batches plus a list of 16 files to delete), fix-lint-analytics-docs.patch, analytics-docs.test.ts, fix-ci-round2.patch, fix-ci-round2-files.zip.
### 5.5 Verification status
Passed in the sandbox: client and server typecheck (before the later test-only edits), oxlint, pnpm i18n:check, 1,201 unit tests across 60 branding-touched files with zero regressions, the installer workflow's own gate (8 files, 64 tests), release-script and workflow tests, control-plane tests (143 of 143 after revert), box.linux, key-readback, analytics-docs, routine-cron.
Not verified: Windows shards, Node 24, node:sqlite suites (including SharedVpsDesktopControls.test.ts), the e2e and Electron tests touched by the branding edit (reverted for safety), the other failing Vitest shards on PR #9, any live GCP/VPS scenario, building or installing the EXE, publishing 0.1.139, the public updater feed, and Check for Updates.
Latest user-reported PR #9 CI: "CI / CI" failed after 3 s; "control-plane check + workerd tests + dry run" failed after 55 s (now explained); Vitest shards 1 to 5 of 8 (ubuntu) failing after 18 to 24 min, with shard 1's box.linux failure explained. The remaining shards' causes were not known when the round 2 patch was made, and the ratio of retired-Boat failures to other failures in them is unknown.
