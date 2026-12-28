# OpenBot 0.1.160 implementation checks

27–28 December 2026 UTC · Local changes against `85796f169`

Use the IDs below with the [audit decisions and upstream commit links](../../implementation_plan.md#detailed-decisions).
The [daily comparison](../upstream-sync.md#openbot-01160-implementation--27-december-2026-utc)
covers subsequent upstream work. These groups share code and test suites.
Test counts overlap.

## What changed and what to check

| IDs | Files and behavior | Regression evidence |
| --- | --- | --- |
| 144, 147, 28 | `electron/save-file.mjs` checks identity before truncation. `server/attachment-containment.ts` checks the open file, link count and size for attachments and originals. `server/zip-archive.ts` handles short reads. | Same-file Save As preserves bytes. A second hard link previously allowed a stored original to refer outside the store. Attachment and original tests now refuse it and exercise normal files, cancellation and replacement. |
| 23, 180, 163 | `server/data/tools.ts` separates imported aliases and result names. `vega-lite-validator.ts` and `DataChart.tsx` keep embedding options under app control. `MarkdownTable.tsx` and `RichTable.tsx` name rendered tables. | Alias and saved-result collision tests, chart option rejection and ordinary table rendering. |
| 2, 6, 7, 14, 22, 141, 149, 150, 181, 194 | `server/mcp-http.ts`, `thread-retention.ts`, `routes/webhooks.ts`, approval and tool selection, `shared/thread-link.ts`, `shared/redact.ts` and Vault parsing restrict destinations, preserve human decisions and mask before truncation. | MCP, webhook, thread, approval, secret overlap and quoted-value tests. Existing authentication and selection settings remain in place. |
| 9, 10, 164, 171, 178 | CDP keyboard and lifecycle code releases keys and listeners after failure. Browser runtime distinguishes an unconfirmed action. Companion viewer and proxy bound buffered data and preserve multilingual events. | Simulated browser disconnection, keyboard failure, viewer buffering and proxy tests. No changes to browser selection, VPS recovery or phone pairing. |
| 8, 27, 34, 161 | `server/waits.ts`, `routine-recovery.ts`, `routine-intervals.ts` and Inbox reply handling preserve question identity, unwind failed setup, handle a skipped weekly time and recover paused work. | Wait, Inbox and routine tests check the next occurrence and prevent duplicate continuation. |
| 20, 177, 195, 196 | `server/delta-context.ts` and room sessions preserve history gaps and limits. `memory-forget.ts` checks continuation lines. The existing protected-note comparison already handled CRLF. | Delta, room and multiline memory tests. ID 196 adds coverage only. |
| 31, 35, 79, 146, 151, 154, 162, 176, 185 | `message-db.ts`, `steer-queue.ts`, `store.ts`, `routes/bot-messages.ts` and renderer receipt handling preserve persisted order and send identity. Pending direct messages can move explicitly. | Branch persistence failures, failed dispatch, restart, held and ambiguous receipts. See the independent findings below. |
| 12, 15, 16, 19, 25, 29, 153, 175, 179, 184 | Provider adapters and `thread-model.ts` bound metadata and retries, retain the selected model when a fallback cannot run, interpret context metadata, account for cached input and handle startup and early steering. | Driver, release, context, usage and thread-model tests. No changed provider defaults. |
| 18, 108, 122, 156, 157, 158, 192 | `shared/skill-md.ts`, `server/skill-fetch.ts`, `skill-recovery.ts`, skill routes and Library surfaces handle malformed escapes, BOM and multiline descriptions. Owners can review lesson sharing, open authorized results and recover eligible private skills. | Import and round-trip cases, session and ownership checks and Library tests. Recovery supports simple SKILL.md directories with verifiable POSIX ownership. Recovered skills start disabled and require review. |
| 46, 70, 78, 89, 142, 186 | Chat menu, composer commands, tabs, history and Inbox expose one-reply Markdown export, explicit context actions and completed work. `server/headless/conversation.ts` provides authenticated, read-only `events --conversation --thread ID`. | Navigation and headless tests exercise target selection, history reset, output filtering and existing shortcuts. Tabs are opt-in and history is bounded per window. |
| 83, 87, 93, 113 | Team map, sidebar, room queue and Inbox use existing visible team and delegation data. | Collaboration tests check missing or ambiguous assignments and hidden work. No new delegation permissions or automatic check-ins. |
| 193 | `server/shared-computers.ts`, the negotiated catalog and `electron/shared-computer-access.mjs` limit literal search, line reads and precise replacements to supported shared folders. | Desktop and server checks exercise stale, read-only and unavailable grants. The catalog fixtures include the new operations. Changed-file references carry no verified folder grant, so the Files pane keeps its existing preview and save controls. |
| 182, 191 | `server/checkpoints.ts` sets Git conversion overrides in fresh private shadows only. | The checkpoint suite compares exact bytes under project attributes and existing index interpretation. Deferred 191 because cleanup retries overlap active shadow and pin handling. No automatic cleanup changes. |

## Conversation decisions

These five actions are available only outside cloud and hosted workspaces.
They use the existing session and desktop identities. There is no new account type.

- **57 and 81** use the existing owner or administrator checks. The fork has no room-owner field. Only the latest room plan revision is saved. A bot reply can be selected as a draft for manual acceptance. A person can explicitly copy the plan to the composer. Direct-chat notes are keyed by person and conversation. Neither document enters normal chat history, search, compaction or bot exports by default. Sharing a note is a separate one-time request. The optional SQLite table is created on first save and is included in full workspace backups. Conversation and room deletion remove their respective records from the current database.
- **76** keeps closed room history readable. The server blocks messages, reactions and branch changes until explicit reopening. Title, pin and timeout edits remain available. Active work, outstanding approvals and scheduled work can prevent closure.
- **56** binds confirmed one-time text messages to the originating session or desktop owner. The server must be running to deliver them. It removes entries whose authority or destination no longer exists. For retained schedules, membership changes, a restored workspace or a delay beyond the existing 12-hour catch-up window require review. Reconfirmation retains the text and responders and requires a future time. The server checks visibility and responders again at delivery and never automatically retries an uncertain claim.
- **65** uses an isolated, tool-free request on the selected model only when supported. A temporary exchange expires after an hour of inactivity and supports up to 20 question-answer pairs. A user can explicitly insert an answer into a draft or save the exchange as a new chat. **85** remains deferred. There is no automatic reviewer or extra diagnostic model call.

## Independent findings and verification

Independent testing and review found that a queue move could still succeed after access changed during request parsing. The route now rechecks current authority before the move. Review also found that manual steering could combine a typed message with an app card. The regression failed in both orders and between two different cards. The queue keeps those entries separate while retaining normal batching for the same sender. Scheduled delivery tests also caught missing destination visibility checks when the individual bots remained visible.

The queue and related regression run passed 141 tests across 11 files. The conversation documents, closure, scheduling, side questions and catalog run passed 95 tests across 12 files. These runs include the corrected paths. Independent testing stopped early. The coordinator ran the remaining checks on the integrated tree.

### Follow-up review on 28 December

A second set of independent reviews covered queue display, file and Data behavior and this record. Each implementation group used separate tests.

- **154 and 185.** Three regressions reproduced missing move controls after steering and lost held notices on an unrelated broadcast. An optional in-flight flag on queue snapshots lets the renderer refresh eligibility once steering ends. Held notices follow the same thread and pending message across reordering. The queue run passed 392 tests across 12 suites.
- **193.** A match starting on the LF of a CRLF pair could introduce an extra CR. The edit now preserves the pair or refuses an incomplete replacement. A fileText-enabled directory listing or search can return the composed Unicode spelling of a decomposed name only when both spellings identify the same object. On filesystems where they identify distinct objects, decomposed-only names remain unavailable to the new text operations. The focused Electron run passed 58 tests and skipped four platform-specific cases. Normalization behavior was simulated on Linux.
- **23 and 180.** Creating the first card could overwrite a named `c_1` result or remove it when validation failed. An SQL-only edit of an older chart could fail because the stored options were rejected as new input. Tests reproduced all three failures. A card now takes a distinct result name when a named query already owns the table or is writing it. On reuse, validation discards embedding options from a copy of the stored chart. Explicit new options still fail validation. The Data run passed 172 tests across 11 suites, including concurrent writes and exports.

### Linux checks on 28 December

- `pnpm build` passed both TypeScript checks and the production build. Vite warned about large chunks and a dependency annotation.
- All 605 tests in the 60 outstanding suites passed. These include compaction, room sessions, waits, unattended routines, tool selection, file handling and chat navigation. The 28 other suites from the interrupted run had already reported completion, including one macOS-only skip and two skips for case-insensitive filesystems.
- The combined queue, room, note, side question, Data and tool catalog run passed 194 tests across 24 files. It included the source size and route count checks.
- `pnpm test:packaged-server` passed the standalone launch, 13 proxy paths, stdio, CLI, backup, container, desktop and enterprise layer checks.
- `pnpm test:electron` passed 1,544 tests with 12 skipped. `pnpm check:electron` checked 348 modules with temporary Linux libraries. No system packages were installed.
- `pnpm lint`, `pnpm i18n:check` and `git diff --check` passed. Reviewing additions for excluded integrations found only guards that keep the new local features off on hosted systems.

### Linux checks on 27 December

| Command or scope | Result |
| --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm i18n:check`, `git diff --check` | Passed. All 16 locale catalogs validated. |
| `pnpm build`, `pnpm build:companion`, `pnpm test:packaged-server` | Passed. Vite reported large chunks. The packaged checks covered startup, all 13 proxy paths, MCP, the CLI, backup export and both launchers. |
| `pnpm check:electron`, `pnpm test:electron` | 348 modules syntax-checked using temporary Linux shared libraries. 1,542 tests passed and 12 skipped. |
| Companion proxy and viewer | 43 passed across four files. No Android device tests. |
| Browser CDP subset | 56 passed and 60 skipped. The optional real-Chrome suites require a Chrome binary that was unavailable here. |
| `pnpm exec vitest run --maxWorkers 2 $(cat /tmp/ob160-resume/core.files)` | 2,730 passed and four skipped across 85 files, including the current repair round in [problem.md](../../problem.md#current-bug-round). Later queue changes were rerun separately. |
| `pnpm exec vitest run --maxWorkers 2 $(cat /tmp/ob160-resume/rest.files)` | 118 passed across 13 additional files covering navigation, team labels, skills and Library. |

The workspace restarted before the additional 88-file run reported a total.
The temporary logs from 27 December were cleared by the restart.
The file lists for those two commands can be reconstructed in Bash.

<details>
<summary>Recreate the two test file lists from the repository root</summary>

```bash
core=(
  scripts/package-win-workflow.test.ts
  server/{attachment-originals,attachments,auto-approve,branch-write-durability,browser-runtime,chat-followups,checkpoints,computer-tool-list}.test.ts
  server/browser/cdp/{keyboard-failure,lifecycle-detach}.test.ts
  server/{conversation-documents.e2e,conversation-documents,delta-context,environment,full-access-default.e2e}.test.ts
  server/data/{card-result-tables,load-attachment-aliases,vega-lite-validator}.test.ts
  server/drivers/acp/{acp,background-text}.test.ts
  server/drivers/{antigravity,chat-mcp-tools,claude-project-mcp,claude,codex-release,codex-search-events,codex-turn-usage,codex,openai-chat,openai-context-window,pi,turn-mcp}.test.ts
  server/headless/events.test.ts server/host/{person-first,person-inbox,room-sessions}.test.ts
  server/{mcp-gate,mcp-http,memory-forget,provider-tool-allow,request-auth,room-thread-close.e2e,room-thread-close}.test.ts
  server/routes/{queue-reorder,queued-steer,side-question,webhooks}.test.ts
  server/{routine-interval-gap,routines,shared-computers.e2e,shared-computers,shared-vps-proxy,side-jobs,side-question.e2e}.test.ts
  server/{skill-fetch,team-library,thread-link,thread-model-follow.e2e,thread-model,thread-retention,vps-readiness,waits,workspace,zip-short-reads}.test.ts
  shared/{package-format,redact-linear,skill-md,thread-link}.test.ts
  src/components/{ComposerQueuedMessages.move,ConversationDocuments,RichTable.fit,RichTable,RoomMessageSchedule,SharedVpsDesktopControls,SideQuestionPanel,data/DataChart,useCloudPreview}.test.ts
  src/lib/{composer-commands,export-transcript,usage-snapshot,vault}.test.ts
  src/state/{queue-receipt-order,snapshot-navigation,store}.test.ts
)
rest=(
  server/{routes/skill-share,skill-recovery.e2e,skill-recovery}.test.ts
  src/components/{RoomHeader,SidebarThreadRow,SkillsSection.behavior,TeamMapPage.edges,ThreadChip,ChatNavigation.dom,bot-panel/LibraryTab.dom,inbox/FinishedThreads}.test.ts
  src/lib/{room-threads,chat-history}.test.ts
)
mkdir -p /tmp/ob160-resume
printf '%s\n' "${core[@]}" | sort > /tmp/ob160-resume/core.files
printf '%s\n' "${rest[@]}" | sort > /tmp/ob160-resume/rest.files
```

</details>

The separate collaboration run passed 281 tests. The two navigation runs
passed 226 and 244 tests. The Library and skill recovery run passed 109.
These checks do not establish native Windows, macOS or Android behavior.
The full repository test command was not run.

### Disposable conversation on 28 December

Started `node --experimental-strip-types scripts/control-omb.ts launch` in the foreground. The following commands used only that fixture and its fake engine. For another run use the newly printed URL and newly created IDs.

```sh
url=http://127.0.0.1:20125
pnpm --silent control:omb doctor --url "$url"
pnpm --silent control:omb new-bot --url "$url" --name Cedar
bot=088b95f3-9e80-449f-b3bb-dc0c4b59d392
task=62f47534-f691-4e21-8f1a-4df9ff875a00
pnpm --silent control:omb send --url "$url" --bot "$bot" --task "$task" --text 'Confirm this isolated verification turn'
pnpm --silent control:omb wait --url "$url" --bot "$bot" --task "$task" --timeout 30
pnpm --silent control:omb messages --url "$url" --bot "$bot" --task "$task" --limit 10
```

Message `1de0be03-66a5-4ada-a897-6b8feb4cfac2` settled on that task with
`hello from fake claude`. The local evidence directory was
`/tmp/ob160-resume/` and the launcher log was
`/tmp/openmausbot-verification-evidence/server-1798439161356-5087.log`.
After Ctrl-C, process 5253 and its temporary data directory were gone.
No live app or user data was used.

## Rollback

Revert the affected group of changes and its tests together. For the shared
file operations keep both peers and the catalog fixtures in sync. Before a
server downgrade, resolve or cancel pending room sends, check any uncertain
receipt and explicitly settle closed-thread state. An older server cannot
enforce new closure rules. Keep the optional document table, schedule
journal and private shadow metadata intact. Never replay a pending action
to find out whether it succeeded. Preserve unrelated release edits and
avoid any automatic database restore.
