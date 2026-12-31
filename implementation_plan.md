# OpenBot upstream implementation plan

**27 December 2026 · Release line 0.1.160 · Planning only**

The owner requested this document and its GitHub push. **Wait for an explicit implementation go-ahead before changing the application.** Existing features, workflows, permissions, settings, data and prior repairs take precedence over every upstream idea. If adopting a change would replace an existing solution, keep OpenBot’s solution and document the gap. Ask the owner about unresolved scope before proceeding with the affected item.

[Scope](#scope-by-category) · [Order](#delivery-order) · [Protected behavior](#protected-behavior) · [File permissions](#file-access-decision) · [Work assignments](#work-assignments) · [Verification](#verification-and-rollback) · [Detailed decisions](#detailed-decisions)

## Comparison baseline

| Reference | Meaning |
| --- | --- |
| [OpenBot base `b11bd1170`](https://github.com/TrashCan-Design/OpenBot/commit/b11bd11709ad6116476e3f95129506a3f8f8190e) | Merged base of `release/0.1.160`. The base package is 0.1.159. The separately prepared local 0.1.160 version and workflow edits are outside this documentation change. |
| [OpenMausBot `efd8a78e6`](https://github.com/milind-soni/OpenMausBot/commit/efd8a78e635a316c9c9b17eb84e5e248bc782ae5) | The review from upstream 0.1.164 through the 0.1.222 line and subsequent mainline work grouped 140 earlier topics, 54 additions and two recovered memory issues. |
| [OpenMausBot `c8b698bbc`](https://github.com/milind-soni/OpenMausBot/commit/c8b698bbcfc711084c5d613fd1891b2057fb4d02) | Rechecked upstream HEAD, still 0.1.222. [Seven further non-merge commits](https://github.com/milind-soni/OpenMausBot/compare/efd8a78e635a316c9c9b17eb84e5e248bc782ae5...c8b698bbcfc711084c5d613fd1891b2057fb4d02) include six concerning the Copilot replacement and one concerning an absent ChangeAlerts component and upstream fixtures. Keep the existing Copilot CLI over ACP, account settings and test contracts. |
| [Project instructions](AGENTS.md) · [Operating agreement](inference.txt) · [Handoff](handoff.txt) | Follow the current request and applicable directory rules. Use these records for decisions, regression history and release practice. |
| [Native contracts](final.txt) · [Self-hosting](long.txt) · [Regression map](problem.md) · [Sync log](docs/upstream-sync.md) | Use the current caller to resolve discrepancies in historical descriptions. Prior test reports and plans grant no authority to run deployment or recovery procedures. |

The plan has **196 distinct audit IDs in 82 subcategories**. An ID tracks a topic, which can combine several commits or overlap another topic. A source link identifies evidence to inspect. Some links explain why the change is unsuitable. Patch applicability alone cannot show that a production caller exists or that a change is safe. All future implementation and runtime checks below remain unexecuted as part of this document.

## Scope by category

The owner selected all compatible work in 1, 2, 3, 7, 8 and 16. Visible controls are welcome where needed in 1, 2, 3, 7 and 8, alongside existing actions. Match the existing appearance and keep the same defaults. Other categories follow their specific limits below.

| Category | Owner direction | IDs | Planned | Focus and limits |
| --- | --- | --- | --- | --- |
| [1. Multi-agent collaboration](#1-multi-agent-collaboration) | All compatible | 11 | 7 | Team coordination, optional reviewer and paused-goal recovery. Preserve reach and permission boundaries. |
| [2. Memory and self-improvement](#2-memory-and-self-improvement) | All compatible | 7 | 6 | Private notes, exact forget and retention behavior, history boundaries and reviewed lessons. |
| [3. Skills and reusable workflows](#3-skills-and-reusable-workflows) | All compatible | 9 | 6 | Safer imports, interoperable descriptions, reusable outputs and explicit private skill recovery. |
| [4. Browser and desktop control](#4-browser-and-desktop-control) | Selective | 10 | 3 | Narrow failure handling on active browser paths. Keep engines, fallbacks, settings and gestures. |
| [5. VPS, virtual machines and remote computers](#5-vps-virtual-machines-and-remote-computers) | Selective | 10 | 0 | Preserve current VM and VPS behavior, including shared automatic repair. No planned production edit. |
| [6. Automations and scheduling](#6-automations-and-scheduling) | Selective | 9 | 2 | Fix missed weekly slots and failed waits without changing the scheduling policy. |
| [7. Chat and conversation management](#7-chat-and-conversation-management) | All compatible | 20 | 18 | Preserve delivery and branch consistency before adding optional navigation, queue and room actions. |
| [8. File management and editing](#8-file-management-and-editing) | All compatible · A | 8 | 4 | Prevent corruption. Apply option A within existing grants. No unrestricted host tools. |
| [9. AI models and providers](#9-ai-models-and-providers) | Selective | 27 | 9 | Fix request counting, context metadata and proven driver gaps while retaining provider settings. |
| [10. Voice, images and media](#10-voice-images-and-media) | On hold | 5 | 0 | Keep media, speech and recording changes out, including mixed upstream commits. |
| [11. Connected applications](#11-connected-applications) | Selective | 6 | 2 | Protect webhook access and separate app instructions from typed messages. No new accounts. |
| [12. Application creation and publishing](#12-application-creation-and-publishing) | Selective | 2 | 0 | Verify existing preview behavior. No publishing or installation changes by default. |
| [13. Mobile and companion devices](#13-mobile-and-companion-devices) | Selective | 8 | 2 | Bound viewer buffering and protect phone delivery. Keep pairing, routes, launch settings and revocation. |
| [14. Security, permissions and credentials](#14-security-permissions-and-credentials) | Selective | 22 | 9 | Human approval, credential destinations, path validation and redaction. No Linux sandbox changes. |
| [15. Usage and cost management](#15-usage-and-cost-management) | Selective | 3 | 1 | Correct local accounting only. Keep existing budgets, pause behavior and provider selection. |
| [16. Data, tables and charts](#16-data-tables-and-charts) | All compatible | 3 | 3 | Include all three topics covering imports, saved query results, chart settings and table names. |
| [17. Storage, backups and checkpoints](#17-storage-backups-and-checkpoints) | Selective | 7 | 0 | Consider only isolated checkpoint fidelity and cleanup fixes. Preserve backup and storage contracts. |
| [18. Desktop interface and accessibility](#18-desktop-interface-and-accessibility) | Declined | 7 | 0 | No desktop interface or general accessibility project. Preserve present behavior. |
| [19. Performance, reliability and recovery](#19-performance-reliability-and-recovery) | Extremely restrictive | 9 | 0 | No performance overhaul. Investigate only a demonstrably missing protection with no overlap. |
| [20. Self-hosting, installation and platform support](#20-self-hosting-installation-and-platform-support) | Extremely restrictive | 5 | 0 | Keep current diagnostics and shared VPS repair. No new automatic repair or setup behavior. |
| [21. Tool discovery and agent runtime integration](#21-tool-discovery-and-agent-runtime-integration) | Pending owner decision | 8 | 0 | Preserve discovery and sessions. The owner has not selected this category. |
| **Total** |  | 196 | 72 | 50 fix candidates and 22 additions. Two further checkpoint items are conditional. |

**Interpreting the totals.** The earlier 49 fixes and 21 additions were provisional. Include the two data corrections and one table-label addition. Keep the Windows display rounding item for verification only because the same patch appears under the declined desktop work. Treat both checkpoint improvements separately, subject to the compatibility checks in 17.3. A category marked selective can legitimately yield no change.

| Disposition | IDs | How to use it |
| --- | --- | --- |
| Fix | 50 | Selected for a minimal correction after reproducing the issue. Skip a change that is already covered. |
| Add | 22 | Selected for a compatible addition. New user actions are optional. Existing ones remain accessible. |
| Conditional | 2 | Category 17 only. Proceed only after demonstrating exact compatibility and the failure in a disposable fixture. |
| Check | 27 | Investigation only. A missing guarantee must be demonstrated before proposing any production change. |
| Keep | 28 | Existing coverage, dormant caller or overlap. Preserve the current solution. |
| Hold | 40 | Defer because a contract, setting, capability or related category would change. |
| Exclude | 10 | Conflicts with owner restrictions or depends on an incompatible or retired subsystem. |
| Declined | 7 | The owner does not require category 18. No implementation planned. |
| Pending | 8 | Category 21 awaits a scope decision. No implementation planned. |
| Owner review | 2 | Additional concern requires separate affirmation before changing code. |

Of the 22 original high-priority topics, 20 remain targeted candidates including chart protection. The two Linux bot-box changes remain excluded. Priority never overrides scope. The two connected-app concerns below are already counted among the 196.

| Additional finding awaiting owner review | File and operation | Evidence and impact |
| --- | --- | --- |
| 92 · Stale connection card | [Connector status and authorization handler](server/index.ts#L15181) | A delayed response can use an earlier card snapshot after dismissal or an account change. High impact if it resumes the wrong task. Simulate competing responses before recommending a correction. |
| 99 · Authenticated redirects | [Connector proxy](server/connector-proxy.ts#L140) and [account requests](server/composio.ts#L317) | Some calls rely on default redirect behavior. High impact if a key leaves the intended endpoint. Check two isolated origins separately from MCP. Preserve browser sign-in. |

## Delivery order

Each row describes a separately reviewable group following the implementation go-ahead. Keep unrelated adjustments in different commits. A failure in one group blocks its dependents, while independent authorized work can continue.

| Stage | Count | Audit IDs | Focus and acceptance |
| --- | --- | --- | --- |
| A · Safety and data integrity | 18 | 2, 6, 7, 14, 22, 23, 28, 141, 144, 147, 149, 150, 164, 178, 179, 180, 181, 194 | File identity, attachments, ZIP reads, Data collisions and chart validation, approvals, credentials, webhook visibility, retries and viewer limits. Denied or cancelled operations leave data and permissions intact. |
| B · State and recovery | 16 | 8, 20, 27, 31, 34, 35, 79, 146, 151, 161, 162, 176, 177, 185, 195, 196 | Protect goals, waits, weekly schedules, Inbox delivery, branch persistence, app identity and queue receipts. Interrupt I/O and restart twice. Verify zero unintended repeats. |
| C · Compatibility | 16 | 9, 10, 12, 15, 16, 18, 19, 25, 29, 153, 156, 157, 171, 175, 184, 192 | Provider metadata and startup, cache accounting, existing keyboard and navigation paths, Companion transport and skill parsing. Compare current and older clients with unchanged settings. |
| D · Compatible additions | 16 | 46, 70, 78, 83, 87, 89, 93, 108, 113, 122, 142, 154, 158, 163, 186, 193 | Scoped file tools, explicit queue moves, navigation, status, Library, reply export and table labels. Verify the original workflow with the added control unused, then used, denied and cancelled. |
| E · Design before addition | 6 | 56, 57, 65, 76, 81, 85 | Settle visibility, retention and permission contracts for room plans, reviewer, thread notes, closure, scheduling and side questions. Require reversible, optional state. Preserve existing actions. |
| F · Conditional checkpoint work | 2 | 182, 191 | Review each local shadow-store change in isolation. Retain current snapshots, digest timing and exclusions. Reject the change on any legacy, ownership, cleanup or timing regression. |

### Dependencies that affect the result

1. **Prove the current behavior.** Reproduce each targeted failure on the fork, trace the upstream change and later corrections, then port the smallest applicable logic and regression coverage. For an addition, record the existing paths and an acceptance test for the new action. If the fork already handles the case, preserve it.
2. **Settle and isolate before reordering.** Complete 146 and 162 before 154. Preserve the original exception on a failed launch and leave an uncertain claim interrupted. Reject stale queue moves atomically. A reordered timestamp cannot authorize two unrelated messages to be grouped. Test both orders of app and typed messages.
3. **Keep identity consistent across boundaries.** Address 149 before exposing the optional reviewer. Pair 2 with 150, 141 with 181, 14 with 194, and 176 with 185. Validate the immediate sender, target, thread, account, active generation and permission again after waits and before effects.
4. **Avoid parallel implementations.** Use one context-limit decision for 16, 19, 25 and 184. Coordinate 156, 157 and 192 in the same skill reader. Reuse existing room, task, wait and library storage only when its ownership and visibility match. Do not generalize a provider-specific fix.
5. **Separate platform work.** Companion item 171 is scoped to its existing proxy. It cannot authorize general changes to server streaming in 170. Local VM item 145 does not change VPS timers. The 16.3 table label is the one specific accessibility addition selected under Data. It does not authorize category 18.
6. **Treat unknowns as decisions.** For room revisions, reviewer authority, private notes, closure, room scheduling and side questions, agree the narrow data contract first. Confirm retention, deletion, access, visibility to old clients and downgrade behavior. Ask about unresolved choices that expand privileges, defaults, automation or stored data. If the boundary cannot be enforced, keep the control unavailable.

## Protected behavior

These restrictions apply to production code, tests, fixtures, tools, docs, packaging and upstream imports. Historical names in refusal tests, wire compatibility, attribution or these exclusions must remain inert.

### Systems that stay out of scope

- Exclude Boat VMs and Cloud, `boat.dev`, `BOX_TOKEN`, `BOAT_CI=on` and vendor provisioning through `computer="cloud"`. Keep the retired team-computer and box endpoints disabled, their 410 coverage and necessary self-hosted wire compatibility.
- Exclude vendor cloud sign-in and hosting, Starter limits, subscriptions, hosted billing, Relay and `relay2`, `serve --relay`, encrypted phone relays, Hosted Admin Connector, cloud-home deployment, guest meeting bots, ModelGo and Kiro. Keep private self-hosted connectivity and existing local usage features.
- No default managed Composio broker, compulsory Gmail, SMTP sign-in, automatic bug reporting, server-side gcloud or default-on PostHog. Preserve optional user-configured accounts and owner-managed endpoints. No data collection for skill use or diagnostics.
- Keep voice, media, speech, dictation, media recovery, screen recording and read-aloud changes on hold across all categories. Category 18 is declined. Category 21 needs a separate scope decision. A shared file named under these categories grants no authority to change that behavior.

### Browser, compute and deployment

- Preserve [browser routing](server/host/native-browser.ts), [desktop ownership](server/host/browser-profile-desktop.ts) and [browser runtime](server/browser-runtime.ts). Obscura handles supported reads and Qutebrowser is first for interaction. Keep Cua input, the existing authorized fallbacks, per-bot and named profiles, partition and origin isolation, passkey and consent rules. No silent engine switch or different browser defaults.
- Exclude Ungoogled Chromium, Helium, Steel, browser-use, Playwright MCP, Chrome DevTools MCP, browserless, Lightpanda, sharp and a Python asyncio Qutebrowser bridge. No axstream, cliclick, robotjs, nut.js, xdotool, `/dev/uinput`, Wayland permission bypass or removal of Linux `--no-overlay`. Keep Groq and Cerebras free-tier vision unavailable for browser and computer use.
- Keep the narrow [CDP policy](server/browser/cdp/policy.ts), export-only raw Qutebrowser CDP and origin-bound cookies. No broad Cookie headers, page-script workarounds, wildcard remote origins, fixed port 9223 or leading `--` in `c.qt.args`. Use dynamic guest loopback ports and the current guest launch flags. Restrict container sandbox flags to the container. Preserve `AGENT_BROWSER_NAMESPACE`, the 1–96 character session ID limit and its `[A-Za-z0-9_.-]` alphabet. Strip proxy bypass and Chrome-only launch options from Obscura.
- **Leave shared VPS automatic repair unchanged.** Protect [seat arbitration](server/shared-vps-seat.ts), [gateway recovery](server/shared-vps-gateway.ts), [mutation journal](server/shared-vps-journal.ts), [shared checkpoints](server/shared-vps-checkpoints.ts), private SSH, host trust and FIFO ownership. No new repair loop, automatic reset, alias substitution, tunnel change, desktop shutdown, new mount, extra provisioning, idle-policy rewrite or recovery on an unverified host. An unknown write outcome blocks replay. A handoff requires a fresh observation.
- Preserve existing per-bot, pooled and named VM selection, capacity counting, generation checks, cleanup order, fallback visibility and first-selection behavior. Never destroy a shared profile or computer on one member’s exit. Preserve readiness budgets and one in-flight status poll. Do not capture a screen on malformed or unhealthy reports.
- **Leave Linux isolation unchanged everywhere.** [Detection](server/bot-box/detect.ts#L63) is conditional. [Desktop-only preflight](server/headless/host-doctor.ts#L234) already says the bot sandbox is unnecessary there. The upstream filter patch affects already boxed processes. There is no established browser conflict. Do not add, remove, enable or alter sandboxing, seccomp, broker grants, kernel settings or container isolation on hosts, bots, browsers, VMs or VPS machines. The two box-specific hardening changes stay unapplied.
- Keep control HTTP private, including port 8799. No public VNC, CDP, Docker daemon or new listener. Preserve SSH stdio, private sockets, loopback, host validation, request forgery defenses and egress rules. No unsafe SSH interpolation, automatic key acceptance or `shell: true`. No live VPS, deployment, database repair or installation changes.

### Permissions, providers and clients

- Keep human questions, explicit approvals, outbound checks, tool identity, recipient permissions and the safety floor across modes. Validate the underlying operation of wrappers. Preserve canonical `mcp__<server>__<tool>` identities and current configuration fingerprints. A summary, alias or flattened name can force review but cannot grant authority.
- Keep `BATCH_RUNNERS` exactly `new Set(["run_steps", "run_script"])` in [computer-tool-list.ts](server/computer-tool-list.ts). Neither runner appears on model menus. Keep `browser_batch` deferred. Exclude `oneOf`, `anyOf`, `allOf`, `const` and `format` from advertised MCP input schemas. Preserve complete original validation at dispatch.
- No provider replacement, automatic sign-in, borrowing ambient accounts, private provider API shortcuts, binary upgrades, capability promotion or changes to provider defaults. Keep trusted executables, isolated profiles, private ACLs, bounded model probes, verified hashes, usage baselines, cancellation, process retirement and reload reconciliation. Never resume under stale credentials or duplicate completed actions.
- Preserve native v1 `backend` and `readOnly`, Obscura read-only behavior and exact viewer leases. Use the real `/api/bots/:id/computer/viewer-close`, `/api/bots/:id/computer/control` release and `/api/internal/browser/mcp` paths. There is no `/computer/leave`. Keep trusted bundled assets, Host and Origin checks, authenticated HTTPS handoff, expiring local capabilities and Android route-bound replacement credentials.
- Never put a paired bearer into an external viewer URL, browser Intent, arbitrary request or screenshot. Check browser Origin before Companion authentication. Keep separate device, viewer, bot, thread and launch generations. A stale close, page hide, remount or revoke event must never close a newer session or release a different user’s control.
- Do not leak workspace, control-plane or proxy secrets through child environments, logs, arguments, shell strings, fixtures or commits. Retain narrow allowlists and the existing `OPENMAUSBOT_COMPANY_API_KEY` exception only where required. Use synthetic data and redact private content before shortening diagnostic output.

### Files and settings protected from incidental changes

| Preserve | Constraint on future patches |
| --- | --- |
| [Configuration](server/config.ts), user configuration, credentials, budgets and existing profiles | No default changes, unsolicited migration, broad permission grants or new mandatory account. Add optional wire fields only when required and backward compatible. |
| [Runtime](server/engine-memory.ts), [browser reclamation](server/host/browser-reclaim.ts), [reconnect policy](src/lib/live-events.ts) and [desktop switcher](src/components/DesktopWorkspaceSwitcher.tsx) | No performance retuning, replacement scheduler, automatic restart, hidden-window timer, snapshot cache, changed retry cadence or UI redesign. |
| [Host doctor](server/headless/host-doctor.ts), [installation](deploy/install.sh), [Podman setup](deploy/podman/setup.sh), [Windows preparation](scripts/prepare-cua-win.mjs) and [container image](server/container-image.ts) | Preserve working diagnostics, existing automatic repair, runtime versions, license bytes and image layer. No installer rewrite, server updates, automatic repairs, user workspace mounts or `COPY` in the Dockerfile built from stdin. |
| [Backup policy](server/workspace-backup-policy.ts), [snapshot list](server/workspace-backup-databases.ts), [registry](server/registry-store.ts) and user repositories | No database migration, global backup exclusions, raw live database copies, retention change or editing the user’s Git configuration, index, hooks, refs or worktree for checkpoint maintenance. |
| [Package manifest](package.json), [pnpm lock](pnpm-lock.yaml), [Windows workflow](.github/workflows/package-win.yml) and [Android workflow](.github/workflows/android-test.yml) | Preserve IDs, release triggers, installer-only publication guard, toolchains, provenance and verified pins. No runtime self-updater, MinGW rusty_v8 build, Windows vendor rebuild, publisherName on unsigned packages or generated output in Git. |
| [Branding and compatibility](handoff.txt), [license](LICENSE), notices, enterprise and third-party boundaries | Keep OpenBot, `openbot`, `OPENBOT_*`, `com.openbot.*` and `~/.openbot`. Preserve legacy schemes, migration fallbacks, `OMB_*`, `OPENMAUSBOT_*`, desktop ID `com.openmausbot.app` and Android ID `com.openmausbot.companion`. No global rename. |

The exact file lists in the decisions separate likely edits from context. A file can support two unrelated behaviors. For example, a scoped queue change in `src/state/store.tsx` grants no scope for a snapshot cache or a render optimization. Restrict the diff to the listed behavior and its regression checks.

## File access decision

**Option A is selected.** Add search, reading specific lines and precise text editing only where already authorized. The existing [single-match implementation](electron/shared-computer-access.mjs#L68) is the starting point. Upstream’s OS-account path policy would broaden access. Do not introduce it.

| Existing access | Search and line reads | Edits | Required failure behavior |
| --- | --- | --- | --- |
| Project A, writable | Within the granted folder and active request | One exact match under the existing write grant | Reject stale contents, more than one match, binary input or revoked access without a partial change. |
| Project B, read-only | Within the same verified boundary | No writes, even via direct tool requests | A stale client or forged write must fail on the server and on the desktop. |
| Other Documents, unshared | No path discovery, snippets or filenames | None | Reveal no information about matching files. A link or path into another folder must fail. |
| Grant removed, disabled sharing, offline computer or older client | No new operation unless both peers support it and current authority is established | Existing supported behavior only | Never fall back to the server’s disk, terminal, global host tools or a new offline edit mechanism. |

1. Trace [catalog exposure](server/drivers/agents-catalog.ts#L204), [call dispatch](server/drivers/agents-call.ts#L222), [internal route](server/index.ts#L13231), [server authorization](server/shared-computers.ts#L79), [capability negotiation](server/environment.ts#L136) and [desktop execution](electron/shared-computer-access.mjs#L293). The active shared-folder executor is distinct from the offline copy helper. Leave sharing off wherever it is currently off.
2. Advertise optional support through the existing negotiation mechanism. Older peers receive their current fields and operations. Recheck the current person, turn, computer, folder ID and relative path at execution and before replying. A working directory, attachment, chat link or changed-file digest alone grants no additional folder access. Respect existing provider-specific capability limits.
3. For a selected authorized root, enforce the existing protected-path and file-type checks on each result. Bound file count, bytes, match count, line length and time. Prefer literal search with cancellation, clear truncation feedback and no persistent content index. Never concatenate a root and unchecked user path. Recheck the opened file on identity changes.
4. Reuse single-match replacement and preserve UTF-8, byte order marks and line endings. Keep existing whole-file, append and delete contracts. Do not add mass replacement, silent overwrite or broader deletion. Do not weaken expected-hash checks. Preserve the existing read and write limits.
5. Offer relevant controls alongside Preview and Save a copy only for eligible resources. The [Files panel](src/components/ComputerFilesPane.tsx) must continue to display unshared changes without offering access. Test denial after permission loss, symlink swaps, hidden and protected paths, stale clients, cancellation, large inputs, Windows paths and unchanged upload rules.

## Work assignments

For an authorized implementation round, use the owner’s requested multi-agent workflow. The coordinator assigns at least four distinct workers over the round, with three independent assignments initially when capacity allows. Reserve independent testing and review. With three worker slots the next assignment starts when a slot opens. Record actual participation and any limitation. Do not count failed launches.

| Role | Responsibility | Required handoff |
| --- | --- | --- |
| Coordinator and integrator | Own the branch, upstream comparison, scope, common types, shared file ownership, final patch and any authorized publication. | State baseline, task IDs, dependencies, owners and checks before edits. Resolve conflicting changes in one place. |
| File and data implementer | Start with isolated Save As, attachment, archive and Data checks. Handle the conditional checkpoint designs as a separate patch. | Supply source evidence, exact file identity checks, byte comparisons and failure isolation. |
| Conversation implementer | Own waits, goal recovery, messages, queue identity, branches and scoped actions. | Supply before/after state, restart evidence and proof that an uncertain operation is never replayed. |
| Security and provider implementer | Own human questions, HTTP destinations, masking, retry accounting, context limits and capability tests. | Supply synthetic endpoint traces, negative permission tests and unchanged provider-selection evidence. |
| Client and Companion implementer | Own permitted controls, keyboard and tab cleanup, the existing private viewer and proxy. | Verify existing interactions, unsupported peers, disconnects, revoked access and no new default. |
| Independent tester | Design fault-injection cases before the fix, run affected checks on the integrated tree and keep one disposable home per fixture. | List exact commands, expected and observed results, failed or skipped cases and platform limitations. |
| Independent reviewer | Read the combined diff, both sides of changed contracts, prior regression cases and banned-item rules. Report privately to the coordinator. | Rank findings with file, symbol, evidence and impact. No patch edits, assignments, pushes or autonomous review loops. |

- Agree ownership of `server/index.ts`, `server/store.ts`, `server/routines.ts`, `server/steer-queue.ts`, `server/drivers/acp/core.ts`, `src/state/store.tsx`, `src/components/Composer.tsx`, common wire types and locale files before parallel work. One writer per shared file. Workers never stage, commit or publish on behalf of the coordinator.
- Keep more specific [agent rules](AGENTS.md) in effect. Comments are limited to attribution, external constraints with versions where known, public contracts, upstream issues and security invariants or known risks. Prefer types, tests or names for internal rules. No code narration, banners, commented-out code, lint suppression or history in code comments.
- Respect [file limits](scripts/testing/file-size-ratchet.test.ts) and [route limits](scripts/testing/index-route-ratchet.test.ts). Do not grow listed files or raise their limits. Extract focused logic when needed. Keep new source files at or below 1,000 lines and the 2,000-line hard cap in place. Do not use blanket refactors to accommodate a port.
- Translate new visible actions through the current locale workflow. Keep the 16 catalogs in [src/locales](src/locales), including en, de, es, fr, hi, it, ja, ko, pl, pt-br, ru, tr, uk, vi, zh and zh-tw. Retain accessible names, keyboard navigation, focus, narrow-screen layout, existing shortcuts and input composition.
- For any extra defect, send the owner its name, file and symbol, short evidence and importance. Wait for approval for that defect while continuing independent approved work. Report progress at meaningful milestones. Never turn an old experiment, model choice or agent instruction into an ongoing request for extra work.

## Verification and rollback

### Before editing a selected item

1. Inspect the current branch, base, staged and unstaged changes, package version, workflows and current per-directory instructions. Preserve unrelated work. On the first session of each calendar day fetch upstream and compare its newest commit with this fork before editing. Record the checked revision, applicability, exclusions, adaptations and checks in [the sync log](docs/upstream-sync.md) as part of authorized maintenance.
2. Read the numbered decision and the linked upstream diff, its prerequisites, later corrections and tests. Compare the active caller, permission and storage boundaries, emitted payload, UI consumer and old-client behavior. Never merge an upstream branch wholesale or run an unreviewed upstream script. Preserve attribution and licenses.
3. Capture a baseline with a failing case for the intended correction and a successful case for current behavior. Define the smallest patch and its rollback. Where a test expectation genuinely changes, document the exact contract change and retain the stronger original safety assertions. Check a claim against actual source before labeling it a bug.

### Isolated execution

Follow [the verification guide](docs/verification/README.md) before claiming any server or conversation result. Use a separate foreground fixture and its printed URL. The following commands are for the future authorized run.

```sh
node --experimental-strip-types scripts/control-omb.ts launch
```

In a second terminal substitute the exact URL printed by that fixture for the placeholder. Use its fake engine, webhook port, temporary home, data directory and test accounts only.

```sh
pnpm control:omb doctor --url 'http://127.0.0.1:PORT'
```

Never discover a running instance for a mutation. Use fixture-specific IDs and capture only redacted evidence. Stop each owned launcher with Ctrl-C and verify its children and temporary resources are released. Do not touch the owner’s app, messages, profiles, credentials, backups, phones, private services or shared VPS. Use isolated endpoints for network tests and explicit simulated clocks for scheduling.

| Area | Verification recipe | Evidence to keep |
| --- | --- | --- |
| Team, memory and skills | [Coordination](docs/verification/room-coordination.md), [question cards](docs/verification/question-cards.md), [memory](docs/verification/memory-layer.md), [skills](docs/verification/skill-approval-lifecycle.md) | Two audiences, rejected cross-thread access, one handoff, owner-approved recovery and no duplicate work on restart. |
| Messages and scheduling | [Chat turns](docs/verification/chat-turns.md), [chat UI](docs/verification/chat-ui.md), [waits](docs/verification/waits.md), [routines](docs/verification/proactive-routines.md), [compaction](docs/verification/context-compaction.md) | Same thread, send ID, question, branch and receipt after retries. Preserve manual names, pins, drafts and original send actions. |
| Files and data | [Files](docs/verification/computer-files.md), [Data](docs/verification/data.md), [digests](docs/verification/digests.md), [backup](docs/verification/workspace-backups.md) | Compare bytes, access, exact results, isolation, failure cleanup and preserved settings. Use independent temporary workspaces for a restore. |
| Browser and remote access | [Browser observations](docs/verification/browser-observations.md), [live browser](docs/verification/browser-live.md), [shared VPS](docs/verification/shared-vps-desktop.md), [recovery](docs/verification/vps-recovery.md) | Run only disposable scenarios. Preserve surface selection, owner generations, no write replay, one in-flight readiness probe and read-only views. |
| Providers and approvals | [Tool selection](docs/verification/tool-selection.md), [recovery](docs/verification/provider-recovery.md), [MCP sign-in](docs/verification/mcp-sign-in.md), [Full access](docs/verification/full-access.md), [safety floor](docs/verification/safety-floor.md), [usage](docs/verification/usage-ledger.md) | Measure serialized tools, invocation identity, refused actions, cache attribution, controlled retry counts and fresh versus resumed behavior. |
| Companion | [Phone web app](docs/verification/phone-web-app.md), [historical private pairing cases](docs/verification/android-pairing-viewer-core-2026-12-04.md) | Synthetic devices, expiry and replacement credentials, wrong origin, overflow and revocation during a request. JVM core results alone cannot establish device compatibility. |

### Regression gates and exit criteria

- Recheck the [0.1.159 and earlier repair map](problem.md). In particular preserve a single span per actual native search, provider-specific environment checks, the direct-chat minimum of 4,000 schema bytes after wrapper overhead, full validation of original schemas, complete directory fallback, separate chat and provider readiness, snapshot replay including deletion, and clearing the refresh indicator when preview polling pauses.
- Preserve single-flight retirement with retry after an unconfirmed stop, independent cleanup, secret cleanup before workspace deletion, stale-engine refusal after a failed reload, Windows private ACL checks and the native-read watchdog. Do not modify runtime selection, startup deadlines or signed-in profiles to make a fixture pass.
- Exercise cold and resumed sessions, both valid and malformed inputs, two simultaneous owners, abort during I/O, delayed callbacks, storage failure, immediate restart and second restart when relevant. A failed mutation must not report success. A missing reply must not be treated as permission to repeat an action.
- Run the focused suites listed with the item, adding specific regression cases where needed. Use the repository’s Vitest, Node, Companion and platform runners for their actual file types. Use project JDK 17 tooling for applicable Android core checks. Leave device and app checks to authorized supported infrastructure. Do not install a local emulator. Record unsupported platforms and skips separately.
- For applicable patches run `pnpm typecheck`, `pnpm lint`, `pnpm i18n:check`, affected builds and the size, route, tool schema and banned-item checks. Use the current repository test scripts. Do not weaken assertions, raise limits, silently extend timeouts or replace verification with a green unrelated suite.
- Compare the integrated result to the unchanged baseline. The tester records failing case, positive control, affected paths, fixture identity, commands, result counts, platform limits and remaining risks. The reviewer checks permission changes, race windows, cleanup, failure behavior, legacy compatibility and scope. Correct validated in-scope findings and rerun the affected checks.
- Keep changes individually reversible. On a regression stop the dependent rollout, preserve evidence and undo only the offending patch within the authorized change set. Never reset unrelated work or automatically restore a live database. Optional data must remain readable or safely ignored by the preceding version. A migration or destructive downgrade path requires a separate decision.
- Inspect staged and unstaged diffs and the exact path list. Keep `pnpm-lock.yaml` authoritative. Do not commit local lockfiles, generated bundles, logs, test data, credentials, `dist-server/` or caches. Preserve hooks. Push only on instruction, verify the exact remote head and stop there unless a PR, monitoring, merge, tag, release or deployment is requested separately.

## Detailed decisions

Each category links the requested result to the smallest plausible edit. **Candidate** identifies the likely production files after approval. **Inspect** identifies callers, comparable code and boundaries to leave unchanged for that item. **Checks** lists existing suites to extend or use as regression controls. For held and excluded entries these are reference paths only. Any necessary new helper or test should live beside its existing owner. Do not add new directories, routes or settings merely to mirror upstream.

Each audit ID appears once below. Its upstream links identify example changes, dependencies or corrections, including changes deliberately rejected. IDs 97, 121 and 139 have no reliable single-commit mapping. The group number carries one decimal level. Source line numbers refer to the comparison baseline.

## 1. Multi-agent collaboration

Reuse current rosters, bulletins, task identities, turn limits and durable waits. Departments organize visible teammates. Do not turn them into mandatory routing walls. Keep handoff status limited to what the viewer may see. The proposed review template is opt-in. The writer remains available independently, and the owner retains model choice, cancellation and approval. A suggested starting limit is one correction followed by one final check, confined to this new template and subject to owner confirmation.

### 1.1 Teams and delegation

- **ID 113 · Visible department roles and unchanged delegation** — Add · D\
  Show existing department leadership only where visible in Team Map. Preserve direct cross-team contacts, existing authority and the current selection flow. peer-roster.ts:106 explicitly allows visible cross-department contact. Chief-only routing would change permissions and needs a separate decision.\
  **Candidate** — [`src/components/TeamMapPage.tsx`](src/components/TeamMapPage.tsx)\
  **Inspect** — [`server/peer-roster.ts`](server/peer-roster.ts) · [`server/host/room-access.ts`](server/host/room-access.ts) · [`server/routes/sidebar-sections.ts`](server/routes/sidebar-sections.ts)\
  **Checks** — [`server/peer-roster.test.ts`](server/peer-roster.test.ts) · [`server/peer-roster-owners.test.ts`](server/peer-roster-owners.test.ts) · [`server/host/room-access.test.ts`](server/host/room-access.test.ts) · [`src/components/TeamMapPage.edges.test.ts`](src/components/TeamMapPage.edges.test.ts)\
  **Upstream** — [`c781add36`](https://github.com/milind-soni/OpenMausBot/commit/c781add36bf04130028cc2b425168e3ff8145ed6)

- **ID 104 · Parallel assignments and goal continuity** — Keep\
  Preserve parallel assignments and goal ownership. Check missed-work visibility using the existing coordinator and the restart fix in 161. 5d6ddd106 renames a separate Burst subsystem. It cannot supply continuity to OpenBot on its own. No new execution engine or automatic reruns.\
  **Inspect** — [`server/runtime-coordinator.ts`](server/runtime-coordinator.ts) · [`server/host/goal-turns.ts`](server/host/goal-turns.ts) · [`server/group-goal-run.ts`](server/group-goal-run.ts)\
  **Checks** — [`server/runtime-coordinator.test.ts`](server/runtime-coordinator.test.ts) · [`server/group-goal-run.test.ts`](server/group-goal-run.test.ts) · [`server/room-parallel-threads.e2e.test.ts`](server/room-parallel-threads.e2e.test.ts)\
  **Upstream** — [`5d6ddd106`](https://github.com/milind-soni/OpenMausBot/commit/5d6ddd106b3e2ef4254414a40f8b1009dfecd69a)

### 1.2 Room plans and mentions

- **ID 57 · Plans and room coordination** — Add · E\
  Add a Plan action beside the room bulletin. Use existing room visibility and write checks, reject stale revisions and keep plan content out of ordinary prompts unless explicitly requested. No compatible revision store was found. Require owner-approved writer rules, retention, conflict handling and safe older-client reads before enabling. Leave the bulletin and normal mention behavior intact.\
  **Candidate** — [`server/routes/channels.ts`](server/routes/channels.ts) · [`src/components/RoomBulletin.tsx`](src/components/RoomBulletin.tsx) · [`shared/wire.ts`](shared/wire.ts)\
  **Inspect** — [`server/room-context.ts`](server/room-context.ts) · [`server/host/room-access.ts`](server/host/room-access.ts)\
  **Checks** — [`server/room-context.test.ts`](server/room-context.test.ts) · [`server/room-coordination.e2e.test.ts`](server/room-coordination.e2e.test.ts) · [`server/host/room-access.test.ts`](server/host/room-access.test.ts)\
  **Upstream** — [`2523cf695`](https://github.com/milind-soni/OpenMausBot/commit/2523cf6955ac618b241d5a379c04cea690d174b7)

- **ID 69 · Rooms and plans** — Check\
  Check stale speaker display using the matching live operation and engine turn. Extract a narrow helper for the groupSpeakers reads if the case reproduces. A speaker can be legitimate during startup or handoff. Never release the room lock or advance its queue from display state alone.\
  **Inspect** — [`server/index.ts`](server/index.ts) · [`server/host/room-jobs.ts`](server/host/room-jobs.ts)\
  **Checks** — [`server/room-queue.test.ts`](server/room-queue.test.ts) · [`server/room-recovery.e2e.test.ts`](server/room-recovery.e2e.test.ts) · [`src/lib/room-speaker.test.ts`](src/lib/room-speaker.test.ts)\
  **Upstream** — [`b239a0fc6`](https://github.com/milind-soni/OpenMausBot/commit/b239a0fc64adb819811eec3503aa068ab2831fb9)

- **ID 160 · Retain the shorter room mention chain** — Keep\
  Keep the one-hop limit at index.ts:9537 and its visited-speaker checks. No import planned. Upstream limits total follow-ups across branches. Replacing a depth limit with that count would alter current behavior.\
  **Inspect** — [`server/index.ts`](server/index.ts) · [`server/room-post-budget.ts`](server/room-post-budget.ts)\
  **Checks** — [`server/room-coordination.e2e.test.ts`](server/room-coordination.e2e.test.ts) · [`server/room-post-budget.test.ts`](server/room-post-budget.test.ts)\
  **Upstream** — [`2f24e3a20`](https://github.com/milind-soni/OpenMausBot/commit/2f24e3a20ad68b0ed8a29070d24ee676402ad5e1)

### 1.3 Handoffs and progress

- **ID 87 · Follow-ups and handoffs** — Add · D\
  Display the visible assignee and waiting state from existing task data. Reuse existing durable waits for check-ins, with one continuation per request. 20aaf4f30 implements status display and persistence. Additional scheduled check-ins require separate evidence. Avoid new journals or exposing private work.\
  **Candidate** — [`src/components/ThreadChip.tsx`](src/components/ThreadChip.tsx) · [`src/components/SidebarBotActivity.tsx`](src/components/SidebarBotActivity.tsx)\
  **Inspect** — [`server/waits.ts`](server/waits.ts) · [`server/host/handoff-sent.ts`](server/host/handoff-sent.ts)\
  **Checks** — [`server/waits.test.ts`](server/waits.test.ts) · [`server/host/handoff-sent.test.ts`](server/host/handoff-sent.test.ts) · [`src/components/ThreadChip.test.ts`](src/components/ThreadChip.test.ts) · [`src/components/SidebarBotActivity.test.ts`](src/components/SidebarBotActivity.test.ts)\
  **Upstream** — [`20aaf4f30`](https://github.com/milind-soni/OpenMausBot/commit/20aaf4f3095e46ba2fb7db701cec880d668a3800)

- **ID 83 · Delegated thread labels** — Add · D\
  Offer clearer labels for new delegated threads using already visible parent or job information. Keep user titles and lineage unchanged. Avoid another background model call or disclosing a private brief. The upstream bot-link opener does not exist here.\
  **Candidate** — [`src/components/SidebarThreadRow.tsx`](src/components/SidebarThreadRow.tsx)\
  **Inspect** — [`server/host/work-thread.ts`](server/host/work-thread.ts) · [`server/thread-title.ts`](server/thread-title.ts)\
  **Checks** — [`server/host/work-thread.test.ts`](server/host/work-thread.test.ts) · [`server/thread-title.test.ts`](server/thread-title.test.ts) · [`src/components/SidebarThreadRow.test.ts`](src/components/SidebarThreadRow.test.ts)\
  **Upstream** — [`9ed8f0700`](https://github.com/milind-soni/OpenMausBot/commit/9ed8f07003574e92096ed5069e8ebdc93ab82271)

- **ID 93 · Room queue waiting reason** — Add · D\
  Add a waiting reason in the existing queue display. Resolve a busy location only if that viewer can already see it, otherwise use a generic label. Keep scheduling order, locks, control admission and other desktop UI unchanged. Any new wire field must be optional.\
  **Candidate** — [`server/host/room-jobs.ts`](server/host/room-jobs.ts) · [`src/lib/room-threads.ts`](src/lib/room-threads.ts) · [`src/components/RoomQueueList.tsx`](src/components/RoomQueueList.tsx) · [`src/components/RoomHeader.tsx`](src/components/RoomHeader.tsx)\
  **Inspect** — [`server/room-queue.ts`](server/room-queue.ts) · [`shared/wire.ts`](shared/wire.ts)\
  **Checks** — [`server/room-queue.test.ts`](server/room-queue.test.ts) · [`src/lib/room-threads.test.ts`](src/lib/room-threads.test.ts) · [`src/components/RoomHeader.test.ts`](src/components/RoomHeader.test.ts)\
  **Upstream** — [`a765ea999`](https://github.com/milind-soni/OpenMausBot/commit/a765ea9993cd2d5b42e5c197b705f8f3d5210641)

### 1.4 Review and corrections

- **ID 85 · Optional reviewer and bounded corrections** — Add · E\
  Offer an optional Checker template and reviewed-writing choice alongside Writer. Limit review to supplied material with a read-only capability enforced at dispatch. Keep the chosen provider and normal delegation. One correction and a final check is a proposal for this template only. Existing peers have their own permissions. Do not inherit a project folder or grants by default for the review, auto-create a bot or repeat side effects. Hide the option if review-only execution cannot be enforced. Test cancellation, denial, budget and paired-device setup.\
  **Candidate** — [`src/lib/ready-bots.ts`](src/lib/ready-bots.ts) · [`src/components/ReadyBotGallery.tsx`](src/components/ReadyBotGallery.tsx) · [`src/components/NewBotDialog.tsx`](src/components/NewBotDialog.tsx) · [`server/runtime-coordinator.ts`](server/runtime-coordinator.ts)\
  **Inspect** — [`server/peer-roster.ts`](server/peer-roster.ts) · [`server/index.ts`](server/index.ts) · [`server/bot-cwd.ts`](server/bot-cwd.ts) · [`server/host/work-thread.ts`](server/host/work-thread.ts)\
  **Checks** — [`src/lib/ready-bots.test.ts`](src/lib/ready-bots.test.ts) · [`server/runtime-coordinator.test.ts`](server/runtime-coordinator.test.ts) · [`server/peer-approval.test.ts`](server/peer-approval.test.ts) · [`server/tool-scope.e2e.test.ts`](server/tool-scope.e2e.test.ts) · [`server/bot-cwd.test.ts`](server/bot-cwd.test.ts) · [`server/peer-roster.test.ts`](server/peer-roster.test.ts)\
  **Upstream** — [`1210eeec7`](https://github.com/milind-soni/OpenMausBot/commit/1210eeec773858314a54f3373067a48e985d0153) · [`8aba443e6`](https://github.com/milind-soni/OpenMausBot/commit/8aba443e69695a38a42518f486e1e9fff859dfc3)

- **ID 188 · Filter echoed teammate reports without deleting user text** — Check\
  Only after fixture confirmation, add a separate display helper for complete known report envelopes in assistant text. Preserve raw user text, examples, streaming fragments and stored history. The shared filter is also called before persistence at server/drivers/acp/core.ts:1163. Do not broaden it globally or include cb0b96c72’s unrelated Vault hunk.\
  **Inspect** — [`shared/system-message-guard.ts`](shared/system-message-guard.ts) · [`src/components/ChatView.tsx`](src/components/ChatView.tsx) · [`src/components/GroupView.tsx`](src/components/GroupView.tsx)\
  **Checks** — [`shared/system-message-guard.test.ts`](shared/system-message-guard.test.ts) · [`src/components/ChatView.rows.test.ts`](src/components/ChatView.rows.test.ts) · [`src/components/GroupView.queue.test.ts`](src/components/GroupView.queue.test.ts)\
  **Upstream** — [`cb0b96c72`](https://github.com/milind-soni/OpenMausBot/commit/cb0b96c72913cc8031d56edde84cffd116fafb54)

### 1.5 Paused goals

- **ID 161 · Paused goals and unanswered questions after restart** — Fix · B · High priority\
  In RoutineManager startup, preserve paused room goals and goals waiting for input before settleAsk. Keep the original question and wait time. Persist a missing waitingSince once, even when there are no other interrupted runs. Restart twice, answer once and check the next occurrence. Preserve timeout, delegated work, active-run failure and onRunCut behavior. Do not relaunch paused work.\
  **Candidate** — [`server/routine-recovery.ts`](server/routine-recovery.ts) · [`server/routines.ts`](server/routines.ts)\
  **Inspect** — [`server/index.ts`](server/index.ts)\
  **Checks** — [`server/routine-recovery.test.ts`](server/routine-recovery.test.ts) · [`server/routines.test.ts`](server/routines.test.ts) · [`server/routine-recovery.e2e.test.ts`](server/routine-recovery.e2e.test.ts) · [`server/routines-startup.test.ts`](server/routines-startup.test.ts)\
  **Upstream** — [`650b27b36`](https://github.com/milind-soni/OpenMausBot/commit/650b27b3620b40e68a17fd0d94dc35a98f6615e1)

## 2. Memory and self-improvement

Separate private conversation notes, per-bot memory and shared team memory. For the proposed chat-menu action bind the document to owner and stable thread ID, preserve unsaved drafts by revision, and prevent a late save from replacing a newer edit. Resolve deletion, export, backup, branch and revocation semantics before making notes available. Keep a task’s lessons local until the owner reviews the proposed share.

### 2.1 Conversation memory and drafts

- **ID 81 · Private notes for a conversation** — Add · E\
  Add optional thread notes to the existing chat menu. Scope storage, retrieval and deletion to the current owner and conversation. Keep per-bot and team memory separate. Do not change global memory defaults. Define removal on conversation deletion and loss of access before enabling. Check identical titles across two chats, branch changes, exports, backups and older clients. No automatic migration or cross-chat prompt injection.\
  **Candidate** — [`server/routes/bot-memory.ts`](server/routes/bot-memory.ts) · [`src/components/bot-settings/MemorySection.tsx`](src/components/bot-settings/MemorySection.tsx) · [`src/components/ChatMoreMenu.tsx`](src/components/ChatMoreMenu.tsx)\
  **Inspect** — [`server/workspace.ts`](server/workspace.ts)\
  **Checks** — [`server/routes/bot-memory.test.ts`](server/routes/bot-memory.test.ts) · [`server/memory-room-prompt.e2e.test.ts`](server/memory-room-prompt.e2e.test.ts) · [`server/workspace.test.ts`](server/workspace.test.ts) · [`src/components/ChatMoreMenu.test.ts`](src/components/ChatMoreMenu.test.ts)\
  **Upstream** — [`a1cf5dc6c`](https://github.com/milind-soni/OpenMausBot/commit/a1cf5dc6c3e173143fbb4208aa5e741cfdf0f3a0)

- **ID 53 · Memory drafts across reloads and saves** — Check\
  Check repeated reloads and edits during save. Retain separate drafts for each note and bind late responses to the same document and edit generation. Use the two follow-ups as the relevant evidence. The original 59800d56e is about computer lending. Keep that subsystem unchanged. Adapt only confirmed editor gaps and preserve the current hash conflict prompt.\
  **Inspect** — [`src/components/bot-settings/MemorySection.tsx`](src/components/bot-settings/MemorySection.tsx) · [`src/components/TeamMemoryDialog.tsx`](src/components/TeamMemoryDialog.tsx) · [`src/components/bot-panel/pages.tsx`](src/components/bot-panel/pages.tsx)\
  **Checks** — [`src/components/bot-settings/MemorySection.test.ts`](src/components/bot-settings/MemorySection.test.ts) · [`src/components/TeamMemoryDialog.test.ts`](src/components/TeamMemoryDialog.test.ts) · [`server/team-memory-integrity.e2e.test.ts`](server/team-memory-integrity.e2e.test.ts)\
  **Upstream** — [`59800d56e`](https://github.com/milind-soni/OpenMausBot/commit/59800d56e99e1ab16fd2723460104716ae9bacb7) · [`6e238ade3`](https://github.com/milind-soni/OpenMausBot/commit/6e238ade37c84373f19aa1d8c562bf8ffc849c58) · [`f694cf317`](https://github.com/milind-soni/OpenMausBot/commit/f694cf317ca69a9c9bf91d9896dd91e4c64cf126)

### 2.2 Context and compaction

- **ID 20 · Missing history boundaries after compaction** — Fix · B\
  Have sessionStart record the latest missing middle boundary for noncontiguous retained messages, preserving current sent IDs and the empty-window branch. Check contiguous windows, carried messages, model changes and resume. This must not remove stored history or replay completed actions.\
  **Candidate** — [`server/delta-context.ts`](server/delta-context.ts)\
  **Checks** — [`server/delta-context.test.ts`](server/delta-context.test.ts) · [`server/delta-context.e2e.test.ts`](server/delta-context.e2e.test.ts)\
  **Upstream** — [`a4ad0bfb5`](https://github.com/milind-soni/OpenMausBot/commit/a4ad0bfb59faf38cb51cdc2cc80218dd18cb95cf)

- **ID 177 · Room context limit before compaction** — Fix · B\
  Use the smaller valid compactAt and window limits in the near-compaction predicate. Retain the current ratio and absent-limit handling. Keep Claude-only persistent room sessions and all existing reuse checks. No model, effort or user context setting changes.\
  **Candidate** — [`server/host/room-sessions.ts`](server/host/room-sessions.ts)\
  **Checks** — [`server/host/room-sessions.test.ts`](server/host/room-sessions.test.ts) · [`server/room-sessions.e2e.test.ts`](server/room-sessions.e2e.test.ts)\
  **Upstream** — [`0cae961ce`](https://github.com/milind-soni/OpenMausBot/commit/0cae961ceef3cb860def932aae910b7bf1853927)

### 2.3 Forgetting and retention

- **ID 195 · Forget the complete multiline note** — Fix · B\
  Use entry.body plus its continuation lines for matching in withoutMentions. Remove the full entry only when the matcher succeeds. Test continuation-only matches and adjacent unrelated notes. Preserve source-label exclusion, headings, frontmatter and undo behavior.\
  **Candidate** — [`server/memory-forget.ts`](server/memory-forget.ts)\
  **Inspect** — [`server/memory-entries.ts`](server/memory-entries.ts)\
  **Checks** — [`server/memory-forget.test.ts`](server/memory-forget.test.ts) · [`server/memory-entries.test.ts`](server/memory-entries.test.ts)\
  **Upstream** — [`827ba816a`](https://github.com/milind-soni/OpenMausBot/commit/827ba816aa07feddb9e42fcf35b1b5b64950862d)

- **ID 196 · Keep the newest protected note during CRLF eviction** — Fix · B\
  Normalize the trailing carriage return on the comparison key for the newest protected entry in makeRoom. Verify both LF and CRLF inputs at capacity. Avoid rewriting full notes or changing eviction order. Confirm the parser and comparison use equivalent line endings.\
  **Candidate** — [`server/workspace.ts`](server/workspace.ts)\
  **Inspect** — [`server/memory-entries.ts`](server/memory-entries.ts)\
  **Checks** — [`server/workspace.test.ts`](server/workspace.test.ts) · [`server/memory-entries.test.ts`](server/memory-entries.test.ts)\
  **Upstream** — [`d734dfb85`](https://github.com/milind-soni/OpenMausBot/commit/d734dfb857b58f5a899fd81f27f5c35c189ec86d)

### 2.4 Learning from completed work

- **ID 108 · Owner review before sharing a lesson** — Add · D\
  Offer a privacy preview beside the existing Share action for lessons. Reuse the learning command, masking and existing sharing preferences. Only approved material can leave its current scope. The upstream skill-ownership module is absent. Do not rewrite original skills, change sharing defaults or automatically distribute lessons.\
  **Candidate** — [`server/skill-share.ts`](server/skill-share.ts) · [`src/components/ApprovalCard.tsx`](src/components/ApprovalCard.tsx)\
  **Inspect** — [`server/skill-learn.ts`](server/skill-learn.ts) · [`server/skill-review.ts`](server/skill-review.ts)\
  **Checks** — [`server/skill-share.test.ts`](server/skill-share.test.ts) · [`server/skill-learn.test.ts`](server/skill-learn.test.ts) · [`server/skill-review.test.ts`](server/skill-review.test.ts) · [`src/components/ApprovalCard.test.ts`](src/components/ApprovalCard.test.ts)\
  **Upstream** — [`805104723`](https://github.com/milind-soni/OpenMausBot/commit/80510472309b4481399691b85cea79a05127865f)

## 3. Skills and reusable workflows

Use the existing Library, Skills section and Save Run as Skill action. Inspect and preview before importing. Protect trust checks, ownership, existing precedence, unassignment, disabled libraries and body bytes. A recovery scan is read-only. Recovery requires owner selection and a fresh collision and authorization check. Discovery or a prompt mention cannot establish execution.

### 3.1 Skill libraries and imports

- **ID 18 · Malformed URL escapes during library imports** — Fix · C\
  Catch malformed percent encoding in the existing GitHub path parser and return its unsupported-path error. Preserve all trusted-host, repository and archive path checks. Compare valid escaped paths and invalid segments.\
  **Candidate** — [`server/team-library.ts`](server/team-library.ts)\
  **Checks** — [`server/team-library.test.ts`](server/team-library.test.ts)\
  **Upstream** — [`47fd67c86`](https://github.com/milind-soni/OpenMausBot/commit/47fd67c86ea4d6c830a2d329e10b56efc4a5cc6f)

- **ID 91 · Authorized skill imports and templates** — Check\
  Keep existing import and template handling. Isolate any additional validation to missing cases in authorized local imports, starting with 18. The linked upstream change installs a shared team folder across engines. Exclude shared mounts, hosted dependencies and automatic transfer of grants.\
  **Inspect** — [`server/team-library.ts`](server/team-library.ts) · [`server/skill-fetch.ts`](server/skill-fetch.ts) · [`server/routes/bot-skills.ts`](server/routes/bot-skills.ts)\
  **Checks** — [`server/team-library.test.ts`](server/team-library.test.ts) · [`server/skill-fetch.test.ts`](server/skill-fetch.test.ts) · [`server/team-package-skills.e2e.test.ts`](server/team-package-skills.e2e.test.ts)\
  **Upstream** — [`8c3269b0d`](https://github.com/milind-soni/OpenMausBot/commit/8c3269b0d1da1c600f458a6b24bfced65af00237)

- **ID 120 · Existing skill assignment and precedence** — Keep\
  Keep existing everyBot and assignedSkills handling at skills.ts:1322. Check private-name precedence, disabled library behavior and unassignment. No duplicate global skill store or automatic assignment to new bots. Device account controls are separate from this skill feature.\
  **Inspect** — [`server/skills.ts`](server/skills.ts) · [`server/host/skills-library.ts`](server/host/skills-library.ts) · [`server/routes/bot-skills.ts`](server/routes/bot-skills.ts)\
  **Checks** — [`server/skills-library.test.ts`](server/skills-library.test.ts) · [`server/skills-library-api.test.ts`](server/skills-library-api.test.ts) · [`server/skills-library-config.e2e.test.ts`](server/skills-library-config.e2e.test.ts)\
  **Upstream** — [`b69cab10e`](https://github.com/milind-soni/OpenMausBot/commit/b69cab10eed65302dfd60a6d21a7d2d426b65b35)

### 3.2 Reusable steps and usage

- **ID 110 · Scripts and skill usage** — Check\
  Consider a local usage count in the existing library only when an approved skill invocation can be identified and deduplicated. Do not count discovery, retries or prompt mentions as execution. Avoid telemetry, scripts or collecting message bodies. A reliable usage signal needs confirmation.\
  **Inspect** — [`server/host/skills-library.ts`](server/host/skills-library.ts) · [`server/routes/bot-skills.ts`](server/routes/bot-skills.ts) · [`src/components/SkillsSection.tsx`](src/components/SkillsSection.tsx)\
  **Checks** — [`server/skills-library-api.test.ts`](server/skills-library-api.test.ts) · [`src/components/SkillsSection.behavior.test.ts`](src/components/SkillsSection.behavior.test.ts)\
  **Upstream** — [`00fe3defa`](https://github.com/milind-soni/OpenMausBot/commit/00fe3defab6f21f35bd31f3c892ad53a8665ad0d)

- **ID 122 · Accessible outputs in the Library** — Add · D\
  Expose an owner-only output view in the existing Library. Filter by current access. Reuse Save Run as Skill and existing result links. Keep saved-step execution unchanged. 6ef53dd80 expands the output library. Leave saved-step replay, permissions and hidden batch tools untouched.\
  **Candidate** — [`src/components/bot-panel/LibraryTab.tsx`](src/components/bot-panel/LibraryTab.tsx)\
  **Inspect** — [`server/skill-learn.ts`](server/skill-learn.ts) · [`server/routes/saved-steps.ts`](server/routes/saved-steps.ts)\
  **Checks** — [`server/skill-learn.test.ts`](server/skill-learn.test.ts) · [`server/routes/saved-steps.test.ts`](server/routes/saved-steps.test.ts) · [`src/components/bot-panel/PanelShell.dom.test.ts`](src/components/bot-panel/PanelShell.dom.test.ts)\
  **Upstream** — [`6ef53dd80`](https://github.com/milind-soni/OpenMausBot/commit/6ef53dd808eecd0669edd5e639f151fca87b246c)

### 3.3 Skill file compatibility

- **ID 156 · Bounded multiline skill descriptions** — Fix · C\
  Extend the restricted frontmatter reader to handle bounded literal and folded descriptions and optional version metadata while preserving current one-line behavior. Do not introduce executable YAML features or change name, byte, length and trust checks. Preserve bodies and unsupported metadata on rewrite.\
  **Candidate** — [`shared/skill-md.ts`](shared/skill-md.ts)\
  **Inspect** — [`server/skill-library.ts`](server/skill-library.ts) · [`server/routes/bot-skills.ts`](server/routes/bot-skills.ts)\
  **Checks** — [`server/skills.test.ts`](server/skills.test.ts) · [`server/skill-library.test.ts`](server/skill-library.test.ts) · [`shared/written-skill.test.ts`](shared/written-skill.test.ts)\
  **Upstream** — [`75d15faba`](https://github.com/milind-soni/OpenMausBot/commit/75d15fababf73211454f1deadd79912aec76b669)

- **ID 157 · Recognize a byte order mark during skill import and rewrite** — Fix · C\
  Reuse a single BOM-aware opening boundary in the library import and any confirmed rewrite paths. The basic reader already strips a BOM. Preserve LF or CRLF, body text, unknown fields and a single header. Upstream workspace-skills.ts and share-allow-list.ts are absent here.\
  **Candidate** — [`shared/skill-md.ts`](shared/skill-md.ts) · [`server/skill-library.ts`](server/skill-library.ts)\
  **Checks** — [`server/skills.test.ts`](server/skills.test.ts) · [`server/skill-library.test.ts`](server/skill-library.test.ts)\
  **Upstream** — [`2dbeaea0f`](https://github.com/milind-soni/OpenMausBot/commit/2dbeaea0f78b7bd32dffee9480192aa048988471)

- **ID 192 · Round-trip carriage returns in skill descriptions** — Fix · C\
  Pair carriage-return escaping in yamlFrontmatterValue with decoding in unquoteScalar. Round-trip literal backslashes, carriage returns, quotes and newlines. Keep parser restrictions and all existing one-line output unchanged. Coordinate with 156 and 157 in the same parser.\
  **Candidate** — [`shared/skill-md.ts`](shared/skill-md.ts)\
  **Checks** — [`shared/written-skill.test.ts`](shared/written-skill.test.ts) · [`server/skills.test.ts`](server/skills.test.ts)\
  **Upstream** — [`a3a69aa98`](https://github.com/milind-soni/OpenMausBot/commit/a3a69aa983778cbeb008f910c2a40f7eac08016b)

### 3.4 Private skill recovery

- **ID 158 · Owner-reviewed recovery of orphaned private skills** — Add · D\
  Show orphaned private skills in the owner’s skill library. Preview recovery only after verifying ownership and conflicts. Require explicit selection and collision-free recovery, followed by review before activation. Keep the scan read-only. Refuse links, changed ownership, name conflicts and duplicates. An unavailable folder stays untouched. Verify cancellation and interrupted recovery before enabling changes.\
  **Candidate** — [`server/skills.ts`](server/skills.ts) · [`server/routes/bot-skills.ts`](server/routes/bot-skills.ts) · [`src/components/SkillsSection.tsx`](src/components/SkillsSection.tsx)\
  **Checks** — [`server/skills.test.ts`](server/skills.test.ts) · [`server/skill-review.e2e.test.ts`](server/skill-review.e2e.test.ts) · [`src/components/SkillsSection.behavior.test.ts`](src/components/SkillsSection.behavior.test.ts)\
  **Upstream** — [`9594f1636`](https://github.com/milind-soni/OpenMausBot/commit/9594f16362a04e8e69aa7530316f8bca887f68be)

## 4. Browser and desktop control

Scope the keyboard and navigation changes to the CDP implementation already used by eligible sessions. Never activate an unused backend to make a patch applicable. A connection failure during input leaves an uncertain result. Release held keys best-effort, retain the original failure, require a fresh successful observation and never repeat the action automatically. A CPU-load symptom is insufficient evidence to raise timeouts.

### 4.1 Keyboard and navigation cleanup

- **ID 9 · Interrupted keyboard actions** — Fix · C\
  Adapt only the CDP keyboard stroke cleanup. Track attempted presses, release all keys in reverse order and preserve the original error. Inject failures on modifier down, key down and release. Preserve editing shortcuts and existing Cua and Qutebrowser input.\
  **Candidate** — [`server/browser/cdp/keyboard.ts`](server/browser/cdp/keyboard.ts)\
  **Checks** — [`server/browser/cdp/driver-parts.test.ts`](server/browser/cdp/driver-parts.test.ts) · [`server/browser/cdp/s4-actions.e2e.test.ts`](server/browser/cdp/s4-actions.e2e.test.ts)\
  **Upstream** — [`79f016561`](https://github.com/milind-soni/OpenMausBot/commit/79f016561f0a865dafbfec2efae4650ed31655e4)

- **ID 10 · Dispose navigation waits when a tab closes** — Fix · C\
  Use the existing session detach API in both Lifecycle waits. Settle already-closed tabs immediately and dispose listeners and timers once. Keep the fork’s loader ID and stale-event rules. Cover closure before and during each wait and normal completion.\
  **Candidate** — [`server/browser/cdp/wait.ts`](server/browser/cdp/wait.ts)\
  **Inspect** — [`server/browser/cdp/connection.ts`](server/browser/cdp/connection.ts)\
  **Checks** — [`server/browser/cdp/driver-additions.test.ts`](server/browser/cdp/driver-additions.test.ts) · [`server/browser/cdp/connection.test.ts`](server/browser/cdp/connection.test.ts)\
  **Upstream** — [`8a4472fa5`](https://github.com/milind-soni/OpenMausBot/commit/8a4472fa5e401196525e8ff1147fa1622b38e41b)

### 4.2 Browser startup and uncertain actions

- **ID 54 · Windows browser probes** — Check\
  Defer timeout changes. The fork checks active work and uses a 10-second probe. Measure false resets on a loaded Windows fixture before proposing a local guard. Upstream live-start.ts uses a different load model. Increasing the limit delays real failures and changes timing.\
  **Inspect** — [`server/browser-live.ts`](server/browser-live.ts)\
  **Checks** — [`server/browser-live.test.ts`](server/browser-live.test.ts)\
  **Upstream** — [`6b073fe43`](https://github.com/milind-soni/OpenMausBot/commit/6b073fe43bce6335166d45f8ff0e229c2147647a)

- **ID 178 · Recovery after an uncertain browser action** — Fix · A · High priority\
  Require a successful, nonempty observation from the current browser session before clearing uncertainty. Compare daemon response formats in the three follow-ups. Leave routing unchanged. Reject empty and failed probes. Verify one dispatch only, a later valid response and no takeover before recovery. Preserve ordinary completed refusals.\
  **Candidate** — [`server/browser-runtime.ts`](server/browser-runtime.ts) · [`server/browser-tool-shape.ts`](server/browser-tool-shape.ts)\
  **Checks** — [`server/browser-runtime.test.ts`](server/browser-runtime.test.ts) · [`server/browser-tool-shape.test.ts`](server/browser-tool-shape.test.ts) · [`server/browser-secret-hold.test.ts`](server/browser-secret-hold.test.ts)\
  **Upstream** — [`31e711398`](https://github.com/milind-soni/OpenMausBot/commit/31e711398a666d97af510b4e97d594463ae2d827) · [`42dd73e4e`](https://github.com/milind-soni/OpenMausBot/commit/42dd73e4e5f0bcae64af7d1de4470ffbd7bd189b) · [`5ea532782`](https://github.com/milind-soni/OpenMausBot/commit/5ea532782495f248ca4a83a7226e75c4d5715ba2) · [`038cad000`](https://github.com/milind-soni/OpenMausBot/commit/038cad0007b8e5c5343d2bf4a81fe99ca1bfb713)

### 4.3 Dialogs, profiles and navigation

- **ID 43 · Browser dialogs and blocks** — Hold\
  Hold the proposed extra dialog text. Upstream adds a sanitized page identity to a dialog response. Keep current wording and display behavior. The linked diff does not establish network-wide block detection. No raw addresses, changes to consent or automated challenge retries.\
  **Inspect** — [`server/browser/dispatch.ts`](server/browser/dispatch.ts) · [`server/browser-tool-shape.ts`](server/browser-tool-shape.ts)\
  **Checks** — [`server/browser/dispatch.test.ts`](server/browser/dispatch.test.ts) · [`server/browser-tool-shape.test.ts`](server/browser-tool-shape.test.ts)\
  **Upstream** — [`18556f817`](https://github.com/milind-soni/OpenMausBot/commit/18556f81743ee058a47da131cb29265ec8540d3d)

- **ID 52 · Browser pane and navigation rules** — Hold\
  Skip direct import. OpenBot lacks the upstream browser-pane wire protocol. Preserve the viewer window’s isolated partition and existing navigation guard. Introducing the pane would add a new navigation surface. Check rejection of untrusted navigation and permission requests if nearby code changes.\
  **Inspect** — [`electron/main.mjs`](electron/main.mjs) · [`electron/app-frame-guard.mjs`](electron/app-frame-guard.mjs)\
  **Checks** — [`electron/app-frame-guard.node-test.mjs`](electron/app-frame-guard.node-test.mjs) · [`electron/desktop-viewer-permissions.node-test.mjs`](electron/desktop-viewer-permissions.node-test.mjs)\
  **Upstream** — [`7ad250f4c`](https://github.com/milind-soni/OpenMausBot/commit/7ad250f4ca6076744170fcbc11d5be27b5048260)

### 4.4 Display scaling and Linux input

- **ID 33 · Windows display dimensions** — Check\
  The fractional Windows display patch overlaps declined item 82. Preserve the existing screen and input mapping. Only document an independently reproducible browser-specific failure. Do not include the upstream scaling change in this round. Cover 125% and 150% scaling, integer dimensions, fractional values and malformed output. Leave launcher, sandbox and desktop routing unchanged.\
  **Inspect** — [`server/browser/chrome/wrapper.ts`](server/browser/chrome/wrapper.ts)\
  **Checks** — [`server/browser/chrome/wrapper.test.ts`](server/browser/chrome/wrapper.test.ts)\
  **Upstream** — [`7a501740e`](https://github.com/milind-soni/OpenMausBot/commit/7a501740e198eaffc319a308381c81ca06152cc7)

- **ID 167 · Wayland health timeout handling** — Hold\
  Defer changed retry semantics. Retain the existing Wayland failure and permission gates. A future isolated test should distinguish timeouts from permission loss. A retry cannot authorize input during uncertainty. Do not copy upstream runtime restart machinery, alter Linux flags or start a different helper.\
  **Inspect** — [`electron/cua-linux-runtime.cjs`](electron/cua-linux-runtime.cjs) · [`electron/cua.mjs`](electron/cua.mjs)\
  **Checks** — [`electron/cua-linux-runtime.test.mjs`](electron/cua-linux-runtime.test.mjs) · [`electron/cua-linux.test.mjs`](electron/cua-linux.test.mjs)\
  **Upstream** — [`1a6afbf44`](https://github.com/milind-soni/OpenMausBot/commit/1a6afbf4407236dbbe0b384c146e116212811ce3)

### 4.5 Browser changes on hold

- **ID 11 · Failed connection cleanup on the inactive backend** — Hold\
  No retained production caller of ConnectedBackend was identified. The local engine constructs LocalBackend. Keep the dormant connection path unchanged. Do not activate a backend to justify cleanup. If reachable later, close only the failed transport and preserve user-owned tabs.\
  **Inspect** — [`server/browser/backends.ts`](server/browser/backends.ts) · [`server/browser/engines.ts`](server/browser/engines.ts)\
  **Checks** — [`server/browser/backends.test.ts`](server/browser/backends.test.ts) · [`server/browser/engines.test.ts`](server/browser/engines.test.ts)\
  **Upstream** — [`6c8d373a7`](https://github.com/milind-soni/OpenMausBot/commit/6c8d373a763042cbc8d096f8078bbefe4e767f7d)

- **ID 140 · Personal browser extension and fallback changes** — Exclude\
  Exclude personal browser integration and Edge fallback. The representative patch changes Windows browser selection. Keep Obscura reads and Qutebrowser interaction. Preserve the separate authorized Chrome path and notified shared desktop Firefox fallback.\
  **Inspect** — [`server/browser/chrome/launcher.ts`](server/browser/chrome/launcher.ts) · [`server/browser/chrome/resolve.ts`](server/browser/chrome/resolve.ts)\
  **Checks** — [`server/browser/chrome/launcher.test.ts`](server/browser/chrome/launcher.test.ts) · [`server/browser/chrome/resolve.test.ts`](server/browser/chrome/resolve.test.ts) · [`server/browser-dual-routing.test.ts`](server/browser-dual-routing.test.ts)\
  **Upstream** — [`e9cb33fb1`](https://github.com/milind-soni/OpenMausBot/commit/e9cb33fb180663dff335af8a8097199fbbbcacc6)

## 5. VPS, virtual machines and remote computers

The shared path already has explicit control, FIFO scheduling, a recovery journal and health validation. Preserve the owner’s working automatic repair and reset behavior. Reproduce a specific defect with a disposable double before proposing any future change. Keep shared and private aliases separate. A closed viewer does not imply an idle desktop. Existing shared health checks use staged budgets. Never use readiness tuning to weaken SSH identity, image or permission checks.

### 5.1 Destinations and trusted connections

- **ID 95 · VPS connection and alias repair** — Keep\
  Keep the current refusal when the old SSH alias cannot be inventoried. The proposed fallback conflicts with the ownership rule at routes/config.ts:261. Test unreachable, busy and inventory-positive cases. Do not abandon an unverifiable desktop or change host trust.\
  **Inspect** — [`server/routes/config.ts`](server/routes/config.ts) · [`server/cloud-backend.ts`](server/cloud-backend.ts)\
  **Checks** — [`server/routes/config.test.ts`](server/routes/config.test.ts) · [`server/cloud-backend.test.ts`](server/cloud-backend.test.ts) · [`server/vps-inventory.test.ts`](server/vps-inventory.test.ts)\
  **Upstream** — [`3139706af`](https://github.com/milind-soni/OpenMausBot/commit/3139706af7b02a1d7fadc4b78aad19bf9d8bbc33)

- **ID 131 · Named VPS destinations** — Keep\
  Keep current selection. Shared desktops use the app alias and per-bot desktops may override it. Skip the upstream saved-server list and configuration migration. Preserve shared mode on first selection, legacy per-bot assignments and active-owner restrictions. A new naming UI changes settings.\
  **Inspect** — [`server/vps-hosts.ts`](server/vps-hosts.ts) · [`server/shared-vps.ts`](server/shared-vps.ts) · [`src/components/ComputerPanel.tsx`](src/components/ComputerPanel.tsx)\
  **Checks** — [`server/vps-hosts.test.ts`](server/vps-hosts.test.ts) · [`server/vps-routing.test.ts`](server/vps-routing.test.ts) · [`src/components/ComputerPanel.simple.test.ts`](src/components/ComputerPanel.simple.test.ts)\
  **Upstream** — [`5a359d7d6`](https://github.com/milind-soni/OpenMausBot/commit/5a359d7d6b1a0e365b8085b3b11272e0b7b6aa93)

### 5.2 Readiness and diagnostics

- **ID 173 · Reduce private VPS readiness round trips** — Check\
  Preserve existing readiness probes. Only investigate a specific independent failure in a disposable fixture. Keep identity, hardening, timing and health checks intact. No batching or latency optimization is planned. The upstream stage limits differ. Keep shared 2/3/6/8-second stages, existing private deadlines, image checks, diagnostics and viewer-only behavior.\
  **Inspect** — [`server/vps-readiness.ts`](server/vps-readiness.ts) · [`server/vps-computer.ts`](server/vps-computer.ts)\
  **Checks** — [`server/vps-readiness.test.ts`](server/vps-readiness.test.ts) · [`server/vps-computer.test.ts`](server/vps-computer.test.ts) · [`server/vps-computer.runner.test.ts`](server/vps-computer.runner.test.ts)\
  **Upstream** — [`2094d59f1`](https://github.com/milind-soni/OpenMausBot/commit/2094d59f12541dfce81a2201c93f3639e3f7567a)

- **ID 174 · Existing refusal to capture after an unhealthy report** — Keep\
  Both paths validate version, report schema, checks and accepted overall values before a screen read. Preserve structured validation. Test malformed and unhealthy reports with zero capture calls plus valid degraded reports.\
  **Inspect** — [`server/vps-readiness.ts`](server/vps-readiness.ts) · [`server/vps-computer.ts`](server/vps-computer.ts)\
  **Checks** — [`server/vps-readiness.test.ts`](server/vps-readiness.test.ts) · [`server/vps-computer.test.ts`](server/vps-computer.test.ts) · [`src/components/SharedVpsDesktopControls.test.ts`](src/components/SharedVpsDesktopControls.test.ts)\
  **Upstream** — [`926e70cfa`](https://github.com/milind-soni/OpenMausBot/commit/926e70cfaa8a2523dfcd617c51f7df14ca3acc12)

### 5.3 Shared control and recovery

- **ID 72 · VPS cancellation and stalled child** — Keep\
  Keep local mutation journaling, cancellable discovery, FIFO arbitration and fresh post-handoff observation. Skip upstream’s separate RPC queue. Simulate cancellation during a write and gateway restart. Keep later owners blocked through uncertainty, never repeat the write.\
  **Inspect** — [`server/shared-vps-seat.ts`](server/shared-vps-seat.ts) · [`server/shared-vps-gateway.ts`](server/shared-vps-gateway.ts) · [`server/shared-vps-journal.ts`](server/shared-vps-journal.ts)\
  **Checks** — [`server/shared-vps-seat.test.ts`](server/shared-vps-seat.test.ts) · [`server/shared-vps-gateway.test.ts`](server/shared-vps-gateway.test.ts)\
  **Upstream** — [`31997e2e8`](https://github.com/milind-soni/OpenMausBot/commit/31997e2e8b8127ce72ba1531d72cd8045c6a00bc)

- **ID 118 · Additional proxy for boxed VPS tools** — Exclude\
  Skip the boxed proxy and new sandbox plumbing. Preserve the existing private SSH and scoped control bridge. A second RPC layer risks bypassing seat checks, approvals and tool-list limits. Check cancellation without direct bot access to control endpoints.\
  **Inspect** — [`server/vps-container-mcp.ts`](server/vps-container-mcp.ts) · [`server/shared-vps-proxy.ts`](server/shared-vps-proxy.ts) · [`server/shared-vps-gateway.ts`](server/shared-vps-gateway.ts)\
  **Checks** — [`server/vps-container-mcp.test.ts`](server/vps-container-mcp.test.ts) · [`server/shared-vps-proxy.test.ts`](server/shared-vps-proxy.test.ts) · [`server/shared-vps-gateway.test.ts`](server/shared-vps-gateway.test.ts)\
  **Upstream** — [`197d6e589`](https://github.com/milind-soni/OpenMausBot/commit/197d6e58956016d12452acce62d9622a07c02bd4)

### 5.4 Idle shutdown and cleanup

- **ID 42 · Private desktop deletion** — Hold\
  Defer. The fork removes the private VM and workspace before deleting the bot record. Upstream uses its own cleanup receipts and folder-store lifecycle. Restarting destructive cleanup requires proof of target identity and deletion intent. Test interrupted deletion and a replaced target on disposable fixtures only.\
  **Inspect** — [`server/index.ts`](server/index.ts) · [`server/store.ts`](server/store.ts) · [`server/local-vm-inventory.ts`](server/local-vm-inventory.ts)\
  **Checks** — [`server/bot-deletion-write-failure.e2e.test.ts`](server/bot-deletion-write-failure.e2e.test.ts) · [`server/local-vm-inventory.test.ts`](server/local-vm-inventory.test.ts) · [`server/shared-user-profile.e2e.test.ts`](server/shared-user-profile.e2e.test.ts)\
  **Upstream** — [`b65924c46`](https://github.com/milind-soni/OpenMausBot/commit/b65924c46d11abddaa1195baec272ac13550fd23)

- **ID 77 · VPS idle shutdown** — Hold\
  Skip automatic shutdown. The upstream change resets an existing VPS idle timer after viewer loss. OpenBot has separate tunnel expiry and thread tracking. Viewer exit does not establish idle ownership. Never stop a shared or profile-owned computer from a stale viewer close.\
  **Inspect** — [`server/index.ts`](server/index.ts) · [`server/vps-computer.ts`](server/vps-computer.ts) · [`server/vps-tunnel.ts`](server/vps-tunnel.ts) · [`server/shared-vps-seat.ts`](server/shared-vps-seat.ts)\
  **Checks** — [`server/vps-tunnel.test.ts`](server/vps-tunnel.test.ts) · [`server/vps-computer.test.ts`](server/vps-computer.test.ts) · [`server/shared-vps-seat.test.ts`](server/shared-vps-seat.test.ts)\
  **Upstream** — [`8673c2910`](https://github.com/milind-soni/OpenMausBot/commit/8673c29108d2036f439cb2066453e2492ec5c6d5)

- **ID 145 · Local VM suspension retry timing** — Hold\
  Keep current timings. This timer is wired to local VMs with an eight-hour idle default. Upstream would retry failed suspension after at most one hour. The initial window stays unchanged, but failed-stop cadence changes. Cover profile owners, generation changes and intervening work before reconsidering.\
  **Inspect** — [`server/computer-idle.ts`](server/computer-idle.ts) · [`server/local-vm-settings.ts`](server/local-vm-settings.ts) · [`server/index.ts`](server/index.ts) · [`server/shared-vps-gateway.ts`](server/shared-vps-gateway.ts)\
  **Checks** — [`server/computer-idle.test.ts`](server/computer-idle.test.ts) · [`server/local-vm-inventory.test.ts`](server/local-vm-inventory.test.ts)\
  **Upstream** — [`38b74f279`](https://github.com/milind-soni/OpenMausBot/commit/38b74f2795af58370391a33063116df0ec78fc38)

### 5.5 Private folder sharing

- **ID 103 · Private Docker folders** — Hold\
  Defer direct host mounts. Existing scoped file copies do not authorize persistent Docker mounts. No new folder setting or image change. Host access changes the isolation boundary. A future separate design needs owner selection, read-only defaults, canonical paths and immediate revocation.\
  **Inspect** — [`server/container-computer.ts`](server/container-computer.ts) · [`server/routes/computers.ts`](server/routes/computers.ts) · [`server/lent-copies.ts`](server/lent-copies.ts)\
  **Checks** — [`server/container-computer.test.ts`](server/container-computer.test.ts) · [`server/routes/computers.test.ts`](server/routes/computers.test.ts) · [`server/lent-copies.test.ts`](server/lent-copies.test.ts)\
  **Upstream** — [`0fe85ede4`](https://github.com/milind-soni/OpenMausBot/commit/0fe85ede495c1bd1c8229e85b406b8a2a64873e3)

## 6. Automations and scheduling

Use fake clocks and named timezones. Test spring-forward gaps, repeated hours, one-off and weekly events, restarts inside and outside the current catch-up window and a failed save. Maintain one occurrence identity and one receipt. Neither a timestamp correction nor a reconnect grants permission to repeat an external action.

### 6.1 Calendar timing and downtime

- **ID 17 · Recurring calls after downtime** — Hold\
  In the existing daily occurrence calculation, consider only the current still-open slot when a stored cursor is too old. Keep once-only handling and room scope. This touches call scheduling. Defer while media is held unless the retained path is confirmed to be a non-media occurrence.\
  **Inspect** — [`server/calendar-calls.ts`](server/calendar-calls.ts)\
  **Checks** — [`server/calendar-calls.test.ts`](server/calendar-calls.test.ts)\
  **Upstream** — [`78f3a1a0b`](https://github.com/milind-soni/OpenMausBot/commit/78f3a1a0bd4eb5e15de878658e7edd01d087a3dd)

- **ID 34 · Weekly schedules through a skipped local time** — Fix · B\
  Extend the bounded calendar search past a skipped weekly wall-clock slot. Compare the existing nine-day search with upstream’s sixteen days. Do not change the saved timezone, recurring interval, catch-up policy or double-run a repeated hour.\
  **Candidate** — [`server/routine-intervals.ts`](server/routine-intervals.ts)\
  **Inspect** — [`shared/routine-schedule.ts`](shared/routine-schedule.ts)\
  **Checks** — [`server/routines.test.ts`](server/routines.test.ts) · [`shared/routine-schedule.test.ts`](shared/routine-schedule.test.ts)\
  **Upstream** — [`ec48552c7`](https://github.com/milind-soni/OpenMausBot/commit/ec48552c74d1730b6d9abab5626d6e9f7d4b9389)

- **ID 152 · Choose how a schedule handles downtime** — Keep\
  Keep the existing twelve-hour catch-up window. An optional per-routine skip policy needs an explicit settings and serialization decision. Changing the default would start or suppress real jobs after downtime. Leave the configuration and phone contract unchanged.\
  **Inspect** — [`server/routines.ts`](server/routines.ts) · [`shared/routine-schedule.ts`](shared/routine-schedule.ts)\
  **Checks** — [`server/routine-due.test.ts`](server/routine-due.test.ts) · [`server/routines-startup.test.ts`](server/routines-startup.test.ts)\
  **Upstream** — [`70ad817a8`](https://github.com/milind-soni/OpenMausBot/commit/70ad817a8cbe354239257165f2ee313450b0e4d5)

### 6.2 Waits, pauses and follow-ups

- **ID 27 · Roll back a newly saved wait when its question fails** — Fix · B · High priority\
  Remove just the new durable wait when its question card throws. Preserve the card error and surface a separate cleanup failure without hiding the original. An undefined card ID is legitimate. If cleanup also fails, the saved wait can return. Check both disk writes, reload, cancellation, durable receipts and unchanged generation checks.\
  **Candidate** — [`server/waits.ts`](server/waits.ts)\
  **Inspect** — [`server/wait-host.ts`](server/wait-host.ts)\
  **Checks** — [`server/waits.test.ts`](server/waits.test.ts) · [`server/waits.e2e.test.ts`](server/waits.e2e.test.ts) · [`server/wait-host.test.ts`](server/wait-host.test.ts)\
  **Upstream** — [`705d21f49`](https://github.com/milind-soni/OpenMausBot/commit/705d21f49b0b77f6dc406ae67325245f921e2105)

- **ID 71 · Automation and coordination** — Keep\
  Keep the existing rule that rework requires a concrete correction. The linked change only addresses how rework is requested. Never let an acknowledgement reopen completed work. Confirm a separate gap before adding any other routine behavior.\
  **Inspect** — [`server/peer-roster.ts`](server/peer-roster.ts) · [`server/drivers/agents-catalog.ts`](server/drivers/agents-catalog.ts)\
  **Checks** — [`server/peer-roster.test.ts`](server/peer-roster.test.ts) · [`server/routine-delegation.e2e.test.ts`](server/routine-delegation.e2e.test.ts)\
  **Upstream** — [`378cc5d8f`](https://github.com/milind-soni/OpenMausBot/commit/378cc5d8f976040ec79c1ca9d3f3658130343c04)

### 6.3 Recurring conversations and limits

- **ID 97 · Unattended automation limits and missed jobs** — Keep\
  Compare the existing occurrence rows, budget checks and missed-job reporting with earlier upstream work. Retain fork scheduling and approval semantics. The earlier report groups several features without a single patch. No new background work, ceilings or retry settings.\
  **Inspect** — [`server/routines.ts`](server/routines.ts) · [`server/automation-reports.ts`](server/automation-reports.ts)\
  **Checks** — [`server/routine-due.test.ts`](server/routine-due.test.ts) · [`server/routine-unattended-approval.e2e.test.ts`](server/routine-unattended-approval.e2e.test.ts)\
  **Upstream** — Topic only, no reliable single patch

- **ID 107 · Script routines and persistent threads** — Exclude\
  Preserve the existing conversation and run identities. The cited upstream feature introduces a script execution path. Exclude it. No arbitrary scripts, hidden batch operations, changed file types or downgrade-incompatible schedule formats.\
  **Inspect** — [`server/routines.ts`](server/routines.ts)\
  **Checks** — [`server/routine-continuity.e2e.test.ts`](server/routine-continuity.e2e.test.ts) · [`server/routine-recovery.test.ts`](server/routine-recovery.test.ts)\
  **Upstream** — [`8f23bf6ea`](https://github.com/milind-soni/OpenMausBot/commit/8f23bf6eab35b03b5cbcc6f66a5c755657950643)

### 6.4 Run history and results

- **ID 49 · Backups, routine reports and checkpoints** — Check\
  Separate checkpoint exclusions from routine reporting. Compare oversized untracked-file handling with the fork’s exclusions before considering an earlier size check. The cited patch changes snapshot coverage. Do not silently omit user files or replace the report pipeline.\
  **Inspect** — [`server/checkpoints.ts`](server/checkpoints.ts) · [`server/automation-reports.ts`](server/automation-reports.ts)\
  **Checks** — [`server/checkpoints.test.ts`](server/checkpoints.test.ts) · [`server/automation-reports.test.ts`](server/automation-reports.test.ts)\
  **Upstream** — [`dd5d15662`](https://github.com/milind-soni/OpenMausBot/commit/dd5d15662c1a9d4599d194eecc05924736cc287c)

- **ID 183 · Index automation history once per view** — Check\
  The upstream run index overlaps the existing list and calendar views. Record only reproducible history or result defects. No indexing or timing change is planned. Require output parity and a measured improvement on a large fixture. Never sort shared state in place.\
  **Inspect** — [`src/lib/automations.ts`](src/lib/automations.ts) · [`src/lib/routine-calendar.ts`](src/lib/routine-calendar.ts) · [`src/lib/routines.ts`](src/lib/routines.ts)\
  **Checks** — [`src/lib/automations.test.ts`](src/lib/automations.test.ts) · [`src/lib/routine-calendar.test.ts`](src/lib/routine-calendar.test.ts)\
  **Upstream** — [`9e61e3602`](https://github.com/milind-soni/OpenMausBot/commit/9e61e3602a4b6e96f22c3daf99b46b5c0388a56b)

## 7. Chat and conversation management

Keep the active conversation, stable send identity, selected branch and delivery receipt together. Persist a claim before dispatch and a branch update before changing visible state. Distinguish rejected, interrupted, pending, held and confirmed work. New actions belong in the existing composer, message menus or navigation. Enter, Steer, Edit, Delete, full export, archive, pins and normal ordering remain intact. Reordering is restricted to contiguous eligible messages in one direct chat.

### 7.1 Inbox and thread navigation

- **ID 8 · Route Inbox answers to the original open question** — Fix · B · High priority\
  In the origin lookup at line 397, prefer the copy whose source question remains open. Keep the existing fallback if no live copy remains. Check duplicates across visible chats and already answered copies. Do not widen the audience or change approval authorization.\
  **Candidate** — [`server/host/person-inbox.ts`](server/host/person-inbox.ts)\
  **Inspect** — [`server/routes/inbox.ts`](server/routes/inbox.ts)\
  **Checks** — [`server/host/person-inbox.test.ts`](server/host/person-inbox.test.ts) · [`server/routes/inbox.test.ts`](server/routes/inbox.test.ts)\
  **Upstream** — [`3a4d7f992`](https://github.com/milind-soni/OpenMausBot/commit/3a4d7f992a8fda21c1536e01420bb0cd1715e2e2)

- **ID 76 · Explicit room thread closure and reopening** — Add · E\
  Add an explicit Close or Reopen action in the room thread menu, separate from delete and archive. Defer any automatic reopening rule. Require backward-compatible optional state and deny closure while work or questions are active. The local patch schema has no closed state. Requires durable optional metadata, old-client compatibility and decisions on active jobs. Do not allow silent bot-initiated closure.\
  **Candidate** — [`server/routes/channels.ts`](server/routes/channels.ts) · [`server/store.ts`](server/store.ts) · [`src/components/SidebarGroupThreadList.tsx`](src/components/SidebarGroupThreadList.tsx) · [`shared/wire.ts`](shared/wire.ts)\
  **Checks** — [`server/room-parallel-threads.e2e.test.ts`](server/room-parallel-threads.e2e.test.ts) · [`server/thread-archive.test.ts`](server/thread-archive.test.ts) · [`src/lib/room-threads.test.ts`](src/lib/room-threads.test.ts)\
  **Upstream** — [`ddf029569`](https://github.com/milind-soni/OpenMausBot/commit/ddf0295696b1fde3530c92642351f5c4693eb088)

- **ID 78 · Thread tabs and navigation** — Add · D\
  Offer optional per-bot tabs from the existing thread list and selection actions. Preserve the current sidebar and layout by default. Preserve unread state, manually ordered pins, drafts, model choice and pending work. No duplicate selection store.\
  **Candidate** — [`src/components/ChatView.tsx`](src/components/ChatView.tsx) · [`src/components/SidebarThreadRow.tsx`](src/components/SidebarThreadRow.tsx) · [`src/lib/thread-preferences.ts`](src/lib/thread-preferences.ts)\
  **Checks** — [`src/components/SidebarThreadRow.test.ts`](src/components/SidebarThreadRow.test.ts) · [`src/lib/thread-preferences.test.ts`](src/lib/thread-preferences.test.ts) · [`src/components/ChatView.missing-thread.test.ts`](src/components/ChatView.missing-thread.test.ts)\
  **Upstream** — [`d4f989bea`](https://github.com/milind-soni/OpenMausBot/commit/d4f989bea77b365ddfb3aef78273883dd4c2afdf)

- **ID 89 · Completed work in the Inbox** — Add · D\
  Reuse existing pin and unread state, with an optional completed-work view filtered to visible conversations. Do not replace Inbox ordering or request additional data without access checks. Stale reconnect events must not alter selection.\
  **Candidate** — [`src/components/inbox/InboxPanel.tsx`](src/components/inbox/InboxPanel.tsx) · [`src/components/inbox/inbox-view.ts`](src/components/inbox/inbox-view.ts)\
  **Inspect** — [`src/components/SidebarBotActivity.tsx`](src/components/SidebarBotActivity.tsx) · [`src/state/inbox.ts`](src/state/inbox.ts)\
  **Checks** — [`src/components/inbox/inbox-view.test.ts`](src/components/inbox/inbox-view.test.ts) · [`src/components/inbox/InboxPanel.dom.test.ts`](src/components/inbox/InboxPanel.dom.test.ts) · [`src/components/SidebarBotActivity.test.ts`](src/components/SidebarBotActivity.test.ts)\
  **Upstream** — [`bedfa6f5f`](https://github.com/milind-soni/OpenMausBot/commit/bedfa6f5f72e632d91fdfb760a12fed803f8eb44)

- **ID 96 · Respect automatic title preferences** — Check\
  Use the existing threadTitleGate for automatic direct and group titles where its checks are currently skipped. Keep expected-title guards against a later manual rename. The upstream patch covers policy gating only. Do not force automatic generation, start additional model requests or change title settings.\
  **Inspect** — [`server/index.ts`](server/index.ts) · [`server/thread-title-generate.ts`](server/thread-title-generate.ts)\
  **Checks** — [`server/thread-title.test.ts`](server/thread-title.test.ts) · [`server/thread-title-regenerate.e2e.test.ts`](server/thread-title-regenerate.e2e.test.ts)\
  **Upstream** — [`bcddbbe6a`](https://github.com/milind-soni/OpenMausBot/commit/bcddbbe6a2bca51d061bc2f3f646e0d6fc96569f)

- **ID 142 · Navigate backward and forward across chats** — Add · D\
  Add Back and Forward beside current chat navigation using a bounded per-window history. Recheck access for stable IDs on every navigation. Preserve composer focus and existing shortcuts. Clear inaccessible history on account, workspace and access changes. Check Back and Forward through a deleted chat, an IME composition and an unsent message.\
  **Candidate** — [`src/App.tsx`](src/App.tsx) · [`src/components/Sidebar.tsx`](src/components/Sidebar.tsx)\
  **Inspect** — [`src/lib/keyboard-shortcuts.ts`](src/lib/keyboard-shortcuts.ts)\
  **Checks** — [`src/lib/keyboard-shortcuts.test.ts`](src/lib/keyboard-shortcuts.test.ts) · [`src/state/store.test.ts`](src/state/store.test.ts) · [`src/components/Sidebar.header.test.ts`](src/components/Sidebar.header.test.ts)\
  **Upstream** — [`dde7a6e8e`](https://github.com/milind-soni/OpenMausBot/commit/dde7a6e8e1645b42152d79ca5e5b39acfe06d79c)

### 7.2 Room messages and side questions

- **ID 46 · Download one completed reply as Markdown** — Add · D\
  Add a single-reply Markdown download action to the existing menu for a completed visible assistant response. Reuse export naming and sanitization. Exclude private metadata, hidden content, live replies and unrelated messages. Do not import voice defaults or change mention limits.\
  **Candidate** — [`src/lib/export-transcript.ts`](src/lib/export-transcript.ts) · [`src/components/message-menu.tsx`](src/components/message-menu.tsx)\
  **Inspect** — [`src/components/ChatView.tsx`](src/components/ChatView.tsx) · [`src/components/GroupView.tsx`](src/components/GroupView.tsx)\
  **Checks** — [`src/lib/export-transcript.test.ts`](src/lib/export-transcript.test.ts) · [`src/components/ChatView.rows.test.ts`](src/components/ChatView.rows.test.ts)\
  **Upstream** — [`882e4f45a`](https://github.com/milind-soni/OpenMausBot/commit/882e4f45add46c4646425c060601a2cf594da8f2)

- **ID 56 · Optional scheduling for room messages** — Add · E\
  Offer Schedule in the existing room composer actions. Confirm time, recipients and authority before creating a schedule. Bind the room and participants at creation and revalidate at delivery. Keep normal Send intact. The upstream room-message target does not exist in OpenBot. Do not repurpose room goals, auto-send, or change existing routine defaults. Coordinate with category 6.\
  **Candidate** — [`src/components/Composer.tsx`](src/components/Composer.tsx) · [`server/routine-input.ts`](server/routine-input.ts) · [`server/routine-load.ts`](server/routine-load.ts) · [`server/routines.ts`](server/routines.ts) · [`shared/routines.ts`](shared/routines.ts)\
  **Inspect** — [`server/host/room-access.ts`](server/host/room-access.ts)\
  **Checks** — [`server/routines.test.ts`](server/routines.test.ts) · [`server/host/room-access.test.ts`](server/host/room-access.test.ts) · [`server/routine-unattended-approval.e2e.test.ts`](server/routine-unattended-approval.e2e.test.ts)\
  **Upstream** — [`2f103409d`](https://github.com/milind-soni/OpenMausBot/commit/2f103409d011cf1ea2c6c2e712de32ff2c0eebe6)

- **ID 65 · Optional side question** — Add · E\
  Offer an explicit side question in the composer with isolated history, cancellation and current thread permissions. Save as a regular thread only on request. Never implicitly send the result onward. No equivalent upstream side-question route here. Define retention and command-name conflicts first. No implicit writes, approval transfer or new automatic provider selection.\
  **Candidate** — [`src/lib/composer-commands.ts`](src/lib/composer-commands.ts) · [`src/components/Composer.tsx`](src/components/Composer.tsx) · [`server/side-jobs.ts`](server/side-jobs.ts) · [`server/routes/tasks.ts`](server/routes/tasks.ts)\
  **Inspect** — [`server/request-auth.ts`](server/request-auth.ts)\
  **Checks** — [`src/lib/composer-commands.test.ts`](src/lib/composer-commands.test.ts) · [`server/side-jobs.test.ts`](server/side-jobs.test.ts) · [`server/independent-threads-api.test.ts`](server/independent-threads-api.test.ts)\
  **Upstream** — [`88c94a39e`](https://github.com/milind-soni/OpenMausBot/commit/88c94a39ebb5fe409cfda43ae8d9e1050c73cee1)

### 7.3 Follow-up queue and ordering

- **ID 31 · Prevent a consumed message from rejoining the queue** — Fix · B · High priority\
  After a matching tool completion marks steering read, clear only the old waits’ requeue callbacks. Preserve timeout monitoring and newer unconsumed waits. Check multiple requests, cancellation and stop followed by another long call. A consumed message must never enter fallback twice.\
  **Candidate** — [`server/host/person-first.ts`](server/host/person-first.ts)\
  **Checks** — [`server/host/person-first.test.ts`](server/host/person-first.test.ts) · [`server/person-first.e2e.test.ts`](server/person-first.e2e.test.ts)\
  **Upstream** — [`1128b084f`](https://github.com/milind-soni/OpenMausBot/commit/1128b084f0dacb5a0d92bd6998a84e2b7911b67d)

- **ID 35 · Queue receipt retention** — Fix · B\
  Refresh an existing consumed queue ID before bounded eviction so overlapping history windows retain newly observed receipts. Preserve the cap, send identity and snapshot ordering. Check a late POST arriving after live delivery and reconnect.\
  **Candidate** — [`src/state/queue-receipts.ts`](src/state/queue-receipts.ts)\
  **Checks** — [`src/state/store.test.ts`](src/state/store.test.ts) · [`src/components/ComposerQueuedMessages.test.ts`](src/components/ComposerQueuedMessages.test.ts)\
  **Upstream** — [`687fb73d8`](https://github.com/milind-soni/OpenMausBot/commit/687fb73d8f6238166550182ecf806efa2a383506)

- **ID 79 · Queue and room consistency** — Fix · B\
  Validate the intended room thread and still-pending queue head before steering. Retain current Enter behavior and visible error handling. Upstream also changes keyboard semantics. Leave them unchanged and test a head swap, thread switch and cancelled item.\
  **Candidate** — [`src/components/Composer.tsx`](src/components/Composer.tsx) · [`server/routes/channels.ts`](server/routes/channels.ts)\
  **Inspect** — [`src/state/store.tsx`](src/state/store.tsx)\
  **Checks** — [`src/components/GroupView.queue.test.ts`](src/components/GroupView.queue.test.ts) · [`src/components/send-key.test.ts`](src/components/send-key.test.ts) · [`src/state/store.test.ts`](src/state/store.test.ts)\
  **Upstream** — [`abb7a08e7`](https://github.com/milind-soni/OpenMausBot/commit/abb7a08e750630100bc3b320509209ff5e110a32)

- **ID 146 · Settle failed follow-up dispatches** — Fix · B · High priority\
  After a successful durable claim, record interrupted status for just those IDs if appending or starting throws. Preserve the original exception and already persisted messages. Keep async rejection handling. The synchronous-failure test currently expects dispatching. Change that status assertion only with explicit no-replay coverage. Simulate pre-claim write failure, partial append, handled refusal and crash. Sequence with 162 before 154.\
  **Candidate** — [`server/steer-queue.ts`](server/steer-queue.ts)\
  **Inspect** — [`server/index.ts`](server/index.ts)\
  **Checks** — [`server/steer-queue.test.ts`](server/steer-queue.test.ts) · [`server/chat-followups-restart.test.ts`](server/chat-followups-restart.test.ts) · [`server/chat-followups.test.ts`](server/chat-followups.test.ts)\
  **Upstream** — [`783748c4b`](https://github.com/milind-soni/OpenMausBot/commit/783748c4b72eb42ae4678333116eb45cd13adeb0)

- **ID 154 · Move pending direct messages without changing normal order** — Add · D\
  Offer Move up and Move down next to Edit and Delete for the owner’s pending direct-chat messages only. Check the exact prior order, owner, thread and current eligibility in one transaction. Reuse queuePosition updates, then broadcast. Keep normal FIFO, Enter, Steer, IDs and receipts. Never cross a held, hidden, app, peer, other-owner or dispatching item. Test reversed timestamps, simultaneous cancellation, retry, restart and stale windows. Room and computer queues stay unchanged.\
  **Candidate** — [`server/message-db.ts`](server/message-db.ts) · [`server/steer-queue.ts`](server/steer-queue.ts) · [`server/routes/bot-messages.ts`](server/routes/bot-messages.ts) · [`src/components/ComposerQueuedMessages.tsx`](src/components/ComposerQueuedMessages.tsx) · [`src/state/store.tsx`](src/state/store.tsx) · [`server/request-auth.ts`](server/request-auth.ts) · [`src/components/Composer.tsx`](src/components/Composer.tsx)\
  **Inspect** — [`server/admission.ts`](server/admission.ts)\
  **Checks** — [`server/chat-followups-restart.test.ts`](server/chat-followups-restart.test.ts) · [`server/routes/queued-steer.test.ts`](server/routes/queued-steer.test.ts) · [`src/components/ComposerQueuedMessages.test.ts`](src/components/ComposerQueuedMessages.test.ts) · [`server/request-auth.test.ts`](server/request-auth.test.ts) · [`server/admission-golden.test.ts`](server/admission-golden.test.ts) · [`server/chat-followups.test.ts`](server/chat-followups.test.ts) · [`server/message-db.test.ts`](server/message-db.test.ts) · [`src/state/store.test.ts`](src/state/store.test.ts)\
  **Upstream** — [`8d636bf53`](https://github.com/milind-soni/OpenMausBot/commit/8d636bf53dcd4bfc5aa14fb8ba5cfcc8eee9776e)

### 7.4 Drafts and delivery status

- **ID 143 · Reduce draft writes without changing send identity** — Check\
  Check for lost send identities across edits, retries and exit. Keep the current draft persistence schedule and avoid batching changes solely for performance. Keep lost-response retry identity and preserve newer send IDs. Compare reload, unavailable storage, multiple windows and IME input.\
  **Inspect** — [`src/lib/drafts.ts`](src/lib/drafts.ts) · [`src/components/Composer.tsx`](src/components/Composer.tsx)\
  **Checks** — [`src/lib/drafts.test.ts`](src/lib/drafts.test.ts) · [`src/components/Composer.ime.test.ts`](src/components/Composer.ime.test.ts)\
  **Upstream** — [`a38f629b9`](https://github.com/milind-soni/OpenMausBot/commit/a38f629b91db3b0c5626115acf66bb866ea48ce9)

- **ID 176 · Bound stalled chat submissions** — Fix · B\
  Use the existing API timeout option only for stalled chat submissions. Resolve live receipts by the same send ID and thread before showing a retry or waiting message. No blanket timeout change. Preserve pending drafts, cancellations and the fork’s live replay while loading snapshots. Never generate a second send identity for uncertain delivery.\
  **Candidate** — [`src/state/store.tsx`](src/state/store.tsx) · [`src/state/optimistic-send.ts`](src/state/optimistic-send.ts)\
  **Inspect** — [`src/components/ChatView.tsx`](src/components/ChatView.tsx) · [`src/components/GroupView.tsx`](src/components/GroupView.tsx)\
  **Checks** — [`src/state/store.test.ts`](src/state/store.test.ts) · [`src/components/ChatView.live-status.test.ts`](src/components/ChatView.live-status.test.ts) · [`src/components/GroupView.queue.test.ts`](src/components/GroupView.queue.test.ts)\
  **Upstream** — [`126a592e6`](https://github.com/milind-soni/OpenMausBot/commit/126a592e60897e80254c4df40b27e3d17207cb9c)

- **ID 185 · Show held and unconfirmed chat messages** — Fix · B\
  Validate delivery or queue receipts against the requested thread. Keep held entries visible and report unconfirmed delivery when live reconciliation cannot establish success. Reconcile with 176. Preserve existing image-specific feedback and avoid replaying accepted work or prematurely dismissing pending items.\
  **Candidate** — [`src/state/store.tsx`](src/state/store.tsx) · [`src/state/optimistic-send.ts`](src/state/optimistic-send.ts) · [`src/components/ComposerQueuedMessages.tsx`](src/components/ComposerQueuedMessages.tsx)\
  **Checks** — [`src/state/store.test.ts`](src/state/store.test.ts) · [`src/components/ComposerQueuedMessages.test.ts`](src/components/ComposerQueuedMessages.test.ts) · [`src/components/ChatView.user-bubble.test.ts`](src/components/ChatView.user-bubble.test.ts)\
  **Upstream** — [`a8175f6b1`](https://github.com/milind-soni/OpenMausBot/commit/a8175f6b1dc8802fb2d1f5b4389551a0bbb745d5)

### 7.5 Conversation branches

- **ID 151 · Persist branch edits before updating chat state** — Fix · B · High priority\
  In branchMessage and setActiveLeaf, finish the existing database operation before changing cached messages or selected leaf and emitting updates. Reuse the message and leaf transaction and avoid a second write. message-db.ts:470 already commits the message and leaf. Reuse it. Inject a failed write for each path and verify the visible branch and restart state agree.\
  **Candidate** — [`server/store.ts`](server/store.ts)\
  **Inspect** — [`server/message-db.ts`](server/message-db.ts)\
  **Checks** — [`server/store.test.ts`](server/store.test.ts) · [`server/message-db.test.ts`](server/message-db.test.ts)\
  **Upstream** — [`cd21aad1e`](https://github.com/milind-soni/OpenMausBot/commit/cd21aad1e469e5a9ed7142e605075d1d0737128e)

### 7.6 Thread tools and terminal access

- **ID 70 · Explicit context actions in the command menu** — Add · D\
  Expose context inspection and explicit compaction through existing command actions. Preserve custom skill command precedence, chat folders and previews. Show a confirmation before compaction. The linked patch covers context commands only. Keep announcement, confirmation and engine eligibility rules. No new automatic compaction or standalone PDF runtime.\
  **Candidate** — [`src/lib/composer-commands.ts`](src/lib/composer-commands.ts) · [`src/components/Composer.tsx`](src/components/Composer.tsx)\
  **Inspect** — [`src/lib/context-warning.ts`](src/lib/context-warning.ts) · [`shared/skill-command.ts`](shared/skill-command.ts)\
  **Checks** — [`src/lib/composer-commands.test.ts`](src/lib/composer-commands.test.ts) · [`src/lib/context-warning.test.ts`](src/lib/context-warning.test.ts) · [`server/context-compaction.e2e.test.ts`](server/context-compaction.e2e.test.ts)\
  **Upstream** — [`e975031fd`](https://github.com/milind-soni/OpenMausBot/commit/e975031fd64fdf1cf8a5c6714aab67a252c30095)

- **ID 186 · Terminal conversation access** — Add · D\
  Provide an opt-in, read-only conversation view through authenticated OpenBot CLI event cursors. Require explicit thread selection and stop on revocation. Preserve all current command names. Do not import terminal send, steer, reorder or stop controls. Explicit permission and target semantics would be necessary for a later write-capable design.\
  **Candidate** — [`server/headless/args.ts`](server/headless/args.ts) · [`server/headless/main.ts`](server/headless/main.ts) · [`server/headless/events.ts`](server/headless/events.ts) · [`server/cli-usage.ts`](server/cli-usage.ts)\
  **Checks** — [`server/headless/args.test.ts`](server/headless/args.test.ts) · [`server/headless/events.test.ts`](server/headless/events.test.ts) · [`server/headless/main.test.ts`](server/headless/main.test.ts)\
  **Upstream** — [`a0adbbefa`](https://github.com/milind-soni/OpenMausBot/commit/a0adbbefa4075b4d06c66b5222fe44512dfc6f7b)

## 8. File management and editing

Apply the [file access decision](#file-access-decision). A saved copy, an attachment, an archive member and a granted shared file have different authority checks. Resolve each through its own existing path. For Save As compare opened identities before any destructive open or truncate and keep the same checked destination handle through the write. A duplicate upload must retain the original size, storage, reservation and cleanup checks.

### 8.1 Safe saving and overwriting

- **ID 144 · Prevent Save As from emptying the source** — Fix · A · High priority\
  In withSavableFile.copyTo open the destination without truncation, verify its identity against the still-open source, then write to that same checked handle only if distinct. Keep the existing Save dialog and source validation. Same filename, hard links, read-only source, cancellation and Windows behavior need separate fixtures. A different destination must still overwrite normally.\
  **Candidate** — [`electron/save-file.mjs`](electron/save-file.mjs)\
  **Inspect** — [`electron/main.mjs`](electron/main.mjs)\
  **Checks** — [`electron/save-file.node-test.mjs`](electron/save-file.node-test.mjs)\
  **Upstream** — [`712d95c0f`](https://github.com/milind-soni/OpenMausBot/commit/712d95c0f93ca24d6e01d58791287657ad9acb62)

### 8.2 Attachments and file validation

- **ID 51 · Existing attachment limits and deferred speech changes** — Hold\
  Retain current file caps and MIME checks. The linked upstream patch modifies speech response limits. Remove it from the file work. Speech is on hold. Do not import providers or change the fork’s 100 MB total and separate preview caps.\
  **Inspect** — [`server/attachments.ts`](server/attachments.ts) · [`shared/upload-limits.ts`](shared/upload-limits.ts)\
  **Checks** — [`server/attachments.test.ts`](server/attachments.test.ts) · [`server/composer-attachments.test.ts`](server/composer-attachments.test.ts)\
  **Upstream** — [`64519c98b`](https://github.com/milind-soni/OpenMausBot/commit/64519c98beeb8664a899e9f340d442363fc09c18)

- **ID 147 · Local attachment reads with storage and size checks** — Fix · A · High priority\
  Use a small opened-handle check for retained local attachment reads and existing-upload comparisons. Check regular-file identity, root and byte limits. Trace original-file reads separately. Preserve deduplication, reservations, error cleanup and Windows behavior. Exclude sender migration and retired transfer code.\
  **Candidate** — [`server/attachments.ts`](server/attachments.ts) · [`server/attachment-originals.ts`](server/attachment-originals.ts)\
  **Checks** — [`server/attachments.test.ts`](server/attachments.test.ts) · [`server/attachment-originals.test.ts`](server/attachment-originals.test.ts)\
  **Upstream** — [`7e5155b2e`](https://github.com/milind-soni/OpenMausBot/commit/7e5155b2ec1b82f400360ef93816582e04199e0b)

### 8.3 Archive handling and imports

- **ID 28 · ZIP short reads** — Fix · A\
  Introduce one bounded exact-read helper for asynchronous metadata reads. Use it at the tail, directory, local header and member-name reads. Stop at EOF or zero progress. Preserve size, offset and archive restrictions. No synchronous reader is needed for the current fork.\
  **Candidate** — [`server/zip-archive.ts`](server/zip-archive.ts)\
  **Checks** — [`server/zip-archive.test.ts`](server/zip-archive.test.ts)\
  **Upstream** — [`587c4beb6`](https://github.com/milind-soni/OpenMausBot/commit/587c4beb6fe3440b4488d3bbb390b52f5605e2b7)

- **ID 58 · Archive text encoding and import boundaries** — Check\
  The upstream change decodes text within ZIP members in an attachment-content service absent here. Map any reproducible encoding issue to the retained importer before considering a change. Do not enable new extraction, send file contents to a model automatically or mix credential migration into this item.\
  **Inspect** — [`server/zip-archive.ts`](server/zip-archive.ts) · [`server/attachments.ts`](server/attachments.ts)\
  **Checks** — [`server/zip-archive.test.ts`](server/zip-archive.test.ts) · [`server/attachments.test.ts`](server/attachments.test.ts)\
  **Upstream** — [`1ee770d41`](https://github.com/milind-soni/OpenMausBot/commit/1ee770d41a3fdd02783d18e7137d70cf6ba7a9ed)

### 8.4 Authorized file tools and excluded transfers

- **ID 4 · Attachment names** — Exclude\
  The only direct non-test caller found for saveNamedAttachment is the legacy transfer module. Keep this outside retained upload work. A clean patch does not establish reachability. Never restore a retired service to use a fix.\
  **Inspect** — [`server/attachments.ts`](server/attachments.ts) · [`server/cloud-send-chats.ts`](server/cloud-send-chats.ts)\
  **Checks** — [`server/attachments.test.ts`](server/attachments.test.ts)\
  **Upstream** — [`aea459a1b`](https://github.com/milind-soni/OpenMausBot/commit/aea459a1be5458d994b69009bca24ac44ad51018)

- **ID 5 · Partial attachment writes** — Exclude\
  Normal uploads already repeat partial writes. The cited change applies to the same named transfer path as finding 4. Preserve reservation accounting and completion checks. Never bring back the old transfer flow.\
  **Inspect** — [`server/attachments.ts`](server/attachments.ts) · [`server/cloud-send-chats.ts`](server/cloud-send-chats.ts)\
  **Checks** — [`server/attachments.test.ts`](server/attachments.test.ts)\
  **Upstream** — [`4e130d63f`](https://github.com/milind-soni/OpenMausBot/commit/4e130d63f9cc426352f5f7185872ac60814ae8b2)

- **ID 193 · Option A for authorized search, line reads and precise edits** — Add · D\
  Option A. Add bounded text search and line reads where this person and bot already have verified access. Reuse the exact single-match editor on writable files with line endings preserved. Check capabilities at both ends. Keep current Save a copy and Preview actions. A writable, B read-only, C unshared. Reject changed grants, link escapes, protected files, ambiguous edits and unsupported peers. No home listing, global path layer, shell fallback, offline-copy edits or new provider access. A working folder, digest or chat link alone confers no new access.\
  **Candidate** — [`server/shared-computers.ts`](server/shared-computers.ts) · [`server/environment.ts`](server/environment.ts) · [`server/drivers/agents-catalog.ts`](server/drivers/agents-catalog.ts) · [`electron/computer-sharing.mjs`](electron/computer-sharing.mjs) · [`electron/shared-computer-access.mjs`](electron/shared-computer-access.mjs) · [`src/components/ComputerFilesPane.tsx`](src/components/ComputerFilesPane.tsx)\
  **Inspect** — [`server/workspace.ts`](server/workspace.ts) · [`server/bot-cwd.ts`](server/bot-cwd.ts) · [`server/message-file.ts`](server/message-file.ts) · [`server/drivers/agents-call.ts`](server/drivers/agents-call.ts) · [`server/index.ts`](server/index.ts) · [`server/provider-tool-allow.ts`](server/provider-tool-allow.ts) · [`server/lent-copies.ts`](server/lent-copies.ts) · [`server/config.ts`](server/config.ts)\
  **Checks** — [`server/shared-computers.test.ts`](server/shared-computers.test.ts) · [`electron/shared-computer-access.node-test.mjs`](electron/shared-computer-access.node-test.mjs) · [`electron/lending-guards.node-test.mjs`](electron/lending-guards.node-test.mjs) · [`electron/computer-sharing-races.node-test.mjs`](electron/computer-sharing-races.node-test.mjs) · [`server/message-file.test.ts`](server/message-file.test.ts) · [`server/mcp-tool-schema.test.ts`](server/mcp-tool-schema.test.ts) · [`server/tool-scope.e2e.test.ts`](server/tool-scope.e2e.test.ts) · [`src/components/ComputerFilesPane.test.ts`](src/components/ComputerFilesPane.test.ts) · [`server/drivers/agents-call.test.ts`](server/drivers/agents-call.test.ts) · [`server/drivers/agents-catalog-wire.test.ts`](server/drivers/agents-catalog-wire.test.ts) · [`server/provider-tool-allow.test.ts`](server/provider-tool-allow.test.ts) · [`server/lent-copies.test.ts`](server/lent-copies.test.ts)\
  **Upstream** — [`8d1e5264d`](https://github.com/milind-soni/OpenMausBot/commit/8d1e5264d14498e996fb73bb43ecad01d9c42e02) · [`817ae89cf`](https://github.com/milind-soni/OpenMausBot/commit/817ae89cfb65bab526692b695e67759cd0f75c28) · [`aa3025c00`](https://github.com/milind-soni/OpenMausBot/commit/aa3025c0051f62fe5d2e35bd9c512a490a4f6555) · [`6ec12b73f`](https://github.com/milind-soni/OpenMausBot/commit/6ec12b73f166e39a5bb0e1900187ac6ca2d7d285)

## 9. AI models and providers

Keep existing CLI or API selection and upstream-independent driver logic. Preserve Copilot over ACP, Codex profile isolation and native search evidence, Claude’s current room admission, Antigravity’s trusted CLI and native-read watchdog, tool registration and usage fingerprints. Test model and account changes during discovery. A provider delay still consumes a retry. Never repeat an accepted prompt after tool execution, partial output or cancellation.

### 9.1 Model selection and context size

- **ID 15 · Verify fallback model availability** — Fix · C\
  Check both permission and readiness before replacing an unavailable thread model. Preserve the stored choice when neither engine can run. Cover disabled, signed-out and scope-refused backups alongside a valid fallback. Keep the normal manual selection flow.\
  **Candidate** — [`server/thread-model.ts`](server/thread-model.ts)\
  **Inspect** — [`server/default-model-selection.ts`](server/default-model-selection.ts)\
  **Checks** — [`server/thread-model.test.ts`](server/thread-model.test.ts) · [`server/thread-model-follow.e2e.test.ts`](server/thread-model-follow.e2e.test.ts)\
  **Upstream** — [`f2f58354f`](https://github.com/milind-soni/OpenMausBot/commit/f2f58354face22dfc4966a92e256b4f6e7fa1346)

- **ID 16 · Nested context limits in endpoint metadata** — Fix · C\
  Add nested metadata context_window and context_length to advertisedContextWindow’s existing minimum of positive limits. Group with 19, 25 and 184. Adapt the upstream test to the measured replay fixture. Keep smaller serving limits and ignore malformed metadata.\
  **Candidate** — [`server/drivers/openai-compat.ts`](server/drivers/openai-compat.ts)\
  **Checks** — [`server/drivers/openai-context-window.test.ts`](server/drivers/openai-context-window.test.ts)\
  **Upstream** — [`d32002906`](https://github.com/milind-soni/OpenMausBot/commit/d320029062ffeb52b1382f793f946c55f113229c)

- **ID 19 · Local model context** — Fix · C\
  Use the confirmed LM Studio window from the existing catalog map for compatible model options. Preserve smaller limits and the current fallback if unavailable. Add no new network request. Preserve model ordering and fallback when native metadata is absent.\
  **Candidate** — [`server/drivers/openai-compat.ts`](server/drivers/openai-compat.ts) · [`server/drivers/local-inject.ts`](server/drivers/local-inject.ts)\
  **Checks** — [`server/drivers/openai-context-window.test.ts`](server/drivers/openai-context-window.test.ts) · [`server/drivers/local-inject.test.ts`](server/drivers/local-inject.test.ts)\
  **Upstream** — [`afa0b1d3e`](https://github.com/milind-soni/OpenMausBot/commit/afa0b1d3e32c7c8b893f6cd78d5bc089b47e64e0)

- **ID 25 · Single-model context size** — Fix · C\
  Copy only a confirmed serving size from the existing llama.cpp /props read to an unlisted alias on a single-model server. Include follow-up cda9510d9. Do not copy a training limit after a failed probe or infer an alias on a multi-model endpoint.\
  **Candidate** — [`server/drivers/openai-compat.ts`](server/drivers/openai-compat.ts)\
  **Checks** — [`server/drivers/openai-context-window.test.ts`](server/drivers/openai-context-window.test.ts)\
  **Upstream** — [`1083d7fdf`](https://github.com/milind-soni/OpenMausBot/commit/1083d7fdf37c507f361fee8174afdb7616ebe902) · [`cda9510d9`](https://github.com/milind-soni/OpenMausBot/commit/cda9510d9f5ad34c155d40d8065673999d847bed)

- **ID 114 · Provider and local model handling** — Hold\
  Defer the upstream local request queue and preemptive truncation. The fork already handles size refusal with a smaller retry and measured context. Queueing and another trim policy alter concurrency and replay. Require a reproducible local failure before considering a narrower fix.\
  **Inspect** — [`server/drivers/openai-chat.ts`](server/drivers/openai-chat.ts) · [`server/drivers/chat-size-limit.ts`](server/drivers/chat-size-limit.ts)\
  **Checks** — [`server/drivers/chat-size-limit.test.ts`](server/drivers/chat-size-limit.test.ts) · [`server/drivers/openai-context-window.test.ts`](server/drivers/openai-context-window.test.ts)\
  **Upstream** — [`cef239717`](https://github.com/milind-soni/OpenMausBot/commit/cef239717fb7c02fe04abc13a05f8a5bee0bdf6b)

- **ID 184 · Read LiteLLM input window metadata** — Fix · C\
  Read max_input_tokens from the top level or model_info only as a last resort when no other context metadata gives a valid limit. Reuse the existing catalog response. Do not treat output max_tokens as input capacity. Test invalid and conflicting fields.\
  **Candidate** — [`server/drivers/openai-compat.ts`](server/drivers/openai-compat.ts)\
  **Checks** — [`server/drivers/openai-context-window.test.ts`](server/drivers/openai-context-window.test.ts)\
  **Upstream** — [`cba8fa8ad`](https://github.com/milind-soni/OpenMausBot/commit/cba8fa8ad199b2941fa3bbc5a47f320fc667be48)

### 9.2 Provider retries and streaming

- **ID 59 · Streaming and provider settings** — Hold\
  Defer. The linked patch changes Grok Build SDK model variants. OpenBot has a separate API path and an ACP driver. Do not add an SDK, speed switch or new login flow. This representative patch supplies no independent streaming fix.\
  **Inspect** — [`server/drivers/acp/grok.ts`](server/drivers/acp/grok.ts) · [`server/drivers/grok.ts`](server/drivers/grok.ts)\
  **Checks** — [`server/drivers/acp/grok-catalog.test.ts`](server/drivers/acp/grok-catalog.test.ts) · [`server/drivers/grok.test.ts`](server/drivers/grok.test.ts)\
  **Upstream** — [`bb7fa7cef`](https://github.com/milind-soni/OpenMausBot/commit/bb7fa7cef9bab397a6b87de711e5971538649a9c)

- **ID 73 · Model and helper resilience** — Hold\
  Hold the linked image-refusal logic under category 10. Preserve provider-specific media gates. It changes session behavior and tool transport. Do not generalize it to unrelated engine failures.\
  **Inspect** — [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts) · [`server/drivers/turn-mcp.ts`](server/drivers/turn-mcp.ts)\
  **Checks** — [`server/drivers/acp/acp.test.ts`](server/drivers/acp/acp.test.ts) · [`server/drivers/turn-mcp.test.ts`](server/drivers/turn-mcp.test.ts)\
  **Upstream** — [`e60bfef8a`](https://github.com/milind-soni/OpenMausBot/commit/e60bfef8a3897f9b38e8dc8b232086664e62bc8f)

- **ID 100 · Qwen and compatible API recovery** — Check\
  Defer the Qwen-specific process preload pending reproduction on the supported executable and a focused transport fixture. Existing catalog and approval suites do not simulate write backpressure. A process-wide write override could affect framing or duplicate accepted requests.\
  **Inspect** — [`server/drivers/acp/qwen.ts`](server/drivers/acp/qwen.ts) · [`scripts/bundle-server.mjs`](scripts/bundle-server.mjs)\
  **Checks** — [`server/drivers/acp/qwen-catalog.test.ts`](server/drivers/acp/qwen-catalog.test.ts) · [`server/drivers/acp/qwen-approvals.test.ts`](server/drivers/acp/qwen-approvals.test.ts)\
  **Upstream** — [`df132da13`](https://github.com/milind-soni/OpenMausBot/commit/df132da13f18a9a1e8d1b540aa13a437f23c90a1)

- **ID 179 · Respect the retry ceiling when a provider supplies the delay** — Fix · A · High priority\
  Count every retry once after choosing its delay. Preserve the current 90-second delay limit, body fallback, cancellation and protection against replay. Expect at most three requests and retry events 1 and 2 for repeated 429s with a supplied delay. Do not import upstream timing policy or retry after tool execution.\
  **Candidate** — [`server/drivers/openai-chat.ts`](server/drivers/openai-chat.ts)\
  **Inspect** — [`server/drivers/retry.ts`](server/drivers/retry.ts)\
  **Checks** — [`server/drivers/openai-chat.test.ts`](server/drivers/openai-chat.test.ts) · [`server/drivers/grok.test.ts`](server/drivers/grok.test.ts) · [`server/drivers/retry.test.ts`](server/drivers/retry.test.ts)\
  **Upstream** — [`727769c77`](https://github.com/milind-soni/OpenMausBot/commit/727769c77c84883df52ae6303cbdc4fc11b8e271)

### 9.3 Codex history and continuity

- **ID 12 · Codex release metadata** — Fix · C\
  Limit informational registry JSON to 256 KiB while reading. Cancel unused or failed responses. Retain existing error, cache and version pin behavior. Handle missing lengths and oversized chunks. Preserve pinned CLI versions and update policy.\
  **Candidate** — [`server/drivers/codex-release.ts`](server/drivers/codex-release.ts)\
  **Checks** — [`server/drivers/codex-release.test.ts`](server/drivers/codex-release.test.ts)\
  **Upstream** — [`f70dd3e07`](https://github.com/milind-soni/OpenMausBot/commit/f70dd3e07f1b08f5289cbcef8128b238b1cb0c72)

- **ID 32 · Codex history isolation** — Hold\
  Defer ephemeral Codex history until it can be restricted to legacy full-transcript room sends with no reusable cursor. Current starts are persistent. Broad ephemeral mode could break personal chat history, usage baselines and routine resumes.\
  **Inspect** — [`server/contracts.ts`](server/contracts.ts) · [`server/host/room-sessions.ts`](server/host/room-sessions.ts) · [`server/drivers/codex.ts`](server/drivers/codex.ts)\
  **Checks** — [`server/host/room-sessions.test.ts`](server/host/room-sessions.test.ts) · [`server/drivers/codex.test.ts`](server/drivers/codex.test.ts) · [`server/room-sessions.e2e.test.ts`](server/room-sessions.e2e.test.ts)\
  **Upstream** — [`1e7a6f749`](https://github.com/milind-soni/OpenMausBot/commit/1e7a6f749b91714ebc9c5261fdbdb70ac7cb0474)

- **ID 40 · Codex room continuity** — Keep\
  Keep the Claude-only persistent room allowlist. The upstream Codex room fix depends on a different admission and instruction protocol. Do not reuse room sessions across changed participants, accounts, tool scopes or workspaces.\
  **Inspect** — [`server/host/room-sessions.ts`](server/host/room-sessions.ts) · [`server/drivers/codex-instructions.ts`](server/drivers/codex-instructions.ts)\
  **Checks** — [`server/host/room-sessions.test.ts`](server/host/room-sessions.test.ts) · [`server/drivers/codex-instructions.test.ts`](server/drivers/codex-instructions.test.ts)\
  **Upstream** — [`704615056`](https://github.com/milind-soni/OpenMausBot/commit/704615056680d0bf63d0987c8e8962e48982c0a4)

- **ID 50 · Codex session continuity** — Keep\
  Keep current stable and volatile instruction fingerprints. Defer the upstream routine continuation protocol and new receipt layout. Unverified continuity can retain stale permissions or desynchronize history and counters. Preserve all registration and identity checks.\
  **Inspect** — [`server/drivers/codex.ts`](server/drivers/codex.ts) · [`server/drivers/codex-instructions.ts`](server/drivers/codex-instructions.ts) · [`server/contracts.ts`](server/contracts.ts)\
  **Checks** — [`server/drivers/codex-instructions.test.ts`](server/drivers/codex-instructions.test.ts) · [`server/drivers/codex-turn-usage.test.ts`](server/drivers/codex-turn-usage.test.ts) · [`server/drivers/codex.test.ts`](server/drivers/codex.test.ts)\
  **Upstream** — [`06f163a13`](https://github.com/milind-soni/OpenMausBot/commit/06f163a1309af307602a79513a46360d89e2969c)

- **ID 159 · Codex resume payload evaluation** — Check\
  Evaluate excludeTurns only after proving compatibility with the pinned app-server and existing resume consumers. No CLI change. Missing native history could affect usage baselines and search evidence. Compare fresh and resumed disposable sessions before any adoption.\
  **Inspect** — [`server/drivers/codex.ts`](server/drivers/codex.ts)\
  **Checks** — [`server/drivers/codex.test.ts`](server/drivers/codex.test.ts) · [`server/drivers/codex-turn-usage.test.ts`](server/drivers/codex-turn-usage.test.ts) · [`server/drivers/codex-search-events.test.ts`](server/drivers/codex-search-events.test.ts)\
  **Upstream** — [`d5f89612c`](https://github.com/milind-soni/OpenMausBot/commit/d5f89612c73314c7cd2cf1c9ae376d179595be67)

### 9.4 Claude and Antigravity reliability

- **ID 38 · Antigravity media overflow** — Hold\
  Hold media-history recovery with category 10. Keep the current error path and trusted driver selection. Upstream has a separate outcome classifier absent here. Never invalidate valid current attachments or replay work.\
  **Inspect** — [`server/drivers/antigravity.ts`](server/drivers/antigravity.ts) · [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts)\
  **Checks** — [`server/drivers/antigravity.test.ts`](server/drivers/antigravity.test.ts) · [`server/drivers/antigravity-lifecycle.test.ts`](server/drivers/antigravity-lifecycle.test.ts)\
  **Upstream** — [`7790577a2`](https://github.com/milind-soni/OpenMausBot/commit/7790577a20c4c65974b5e81a2113e18cba45028d)

- **ID 47 · Antigravity missing-model detection before a turn** — Check\
  Consider one Antigravity-only restart after a fresh session lists no models and refuses selection before any prompt was sent. Require a reproducible fixture first. The fork handles stale processes separately. Never switch model, retry accepted work, borrow account state or relax native deadlines.\
  **Inspect** — [`server/drivers/antigravity.ts`](server/drivers/antigravity.ts) · [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts)\
  **Checks** — [`server/drivers/antigravity.test.ts`](server/drivers/antigravity.test.ts) · [`server/drivers/antigravity-lifecycle.test.ts`](server/drivers/antigravity-lifecycle.test.ts) · [`server/drivers/acp/session-model-controls.test.ts`](server/drivers/acp/session-model-controls.test.ts)\
  **Upstream** — [`c5191cdb8`](https://github.com/milind-soni/OpenMausBot/commit/c5191cdb8af4608e8a7d3aefcf8b75971a95ef8f)

- **ID 48 · Antigravity network cleanup** — Exclude\
  Skip the dynamic CLI manifest patch. The fork uses a static, digest-pinned asset map and separate archive transport. No matching release JSON fetch exists here. Importing it would introduce a new runtime selection path.\
  **Inspect** — [`server/drivers/antigravity-release.ts`](server/drivers/antigravity-release.ts) · [`server/drivers/antigravity-runtime.ts`](server/drivers/antigravity-runtime.ts)\
  **Checks** — [`server/drivers/antigravity-runtime.test.ts`](server/drivers/antigravity-runtime.test.ts) · [`server/drivers/antigravity-runtime-selection.test.ts`](server/drivers/antigravity-runtime-selection.test.ts)\
  **Upstream** — [`b8b54ffec`](https://github.com/milind-soni/OpenMausBot/commit/b8b54ffec138bced70e2eab10c24326cfd0fe0f7)

- **ID 84 · Driver reliability** — Check\
  Retain process-tree cleanup. Only evaluate a Hermes-specific shared gateway exception after proving independent ownership. A generic descendant exemption could leave private processes alive after retirement. Verify two simultaneous sessions and restart.\
  **Inspect** — [`server/procs.ts`](server/procs.ts) · [`server/drivers/acp/hermes.ts`](server/drivers/acp/hermes.ts)\
  **Checks** — [`server/kill-tree-linux.test.ts`](server/kill-tree-linux.test.ts) · [`server/drivers/acp/hermes.test.ts`](server/drivers/acp/hermes.test.ts) · [`server/procs.test.ts`](server/procs.test.ts)\
  **Upstream** — [`6eac5069c`](https://github.com/milind-soni/OpenMausBot/commit/6eac5069c7fa86ab745180c6b8a24bdcfc41fe73)

- **ID 148 · Review new Claude catalog entries** — Hold\
  Keep the installed catalog and defaults. The upstream 5.6 entries come from a different model manifest. Do not advertise unverified models, effort levels or windows. Adding choices would change provider settings.\
  **Inspect** — [`server/drivers/claude.ts`](server/drivers/claude.ts) · [`server/drivers/claude-model-extras.ts`](server/drivers/claude-model-extras.ts)\
  **Checks** — [`server/drivers/claude-catalog.test.ts`](server/drivers/claude-catalog.test.ts)\
  **Upstream** — [`9f45fd9d8`](https://github.com/milind-soni/OpenMausBot/commit/9f45fd9d8263a1b08e0166172ff127f6a2b41f54)

- **ID 175 · Avoid blocking Claude launch on project MCP settings** — Fix · C\
  Use a bounded nonblocking open and regular-file check for project MCP JSON. Await it only in existing isolated, non-guest discovery. Keep the separate settings policy. Add a nonregular-file fixture and verify malformed JSON, links, reserved mounts and scope filtering. Preserve project server precedence and stop behavior.\
  **Candidate** — [`server/drivers/claude-project-mcp.ts`](server/drivers/claude-project-mcp.ts) · [`server/drivers/claude.ts`](server/drivers/claude.ts)\
  **Inspect** — [`server/drivers/claude-bot-settings.ts`](server/drivers/claude-bot-settings.ts)\
  **Checks** — [`server/drivers/claude.test.ts`](server/drivers/claude.test.ts) · [`server/drivers/claude-bot-settings.test.ts`](server/drivers/claude-bot-settings.test.ts) · [`server/harness/registry-acp-retirement.test.ts`](server/harness/registry-acp-retirement.test.ts)\
  **Upstream** — [`991e1b540`](https://github.com/milind-soni/OpenMausBot/commit/991e1b540faf4f0d097d866a1983882a04104720)

### 9.5 Driver steering and session isolation

- **ID 29 · Early Pi steering** — Fix · C\
  Allow Pi steering only after that turn’s own prompt acknowledgment. Preserve existing refusal and queue fallback until then. Cover steer before acknowledgment, after acceptance and after stop. Ensure a rejected steer is queued at most once.\
  **Candidate** — [`server/drivers/pi.ts`](server/drivers/pi.ts)\
  **Checks** — [`server/drivers/pi.test.ts`](server/drivers/pi.test.ts) · [`server/steer-queue.test.ts`](server/steer-queue.test.ts)\
  **Upstream** — [`54588180f`](https://github.com/milind-soni/OpenMausBot/commit/54588180f3216852b25bce12e1d5b4a23543bbdc)

- **ID 63 · Device login and sessions** — Hold\
  Keep the existing device-auth controller and login selection. Defer upstream server-install detection. Changing the sign-in branch alters local account ownership and UI. Do not import hosted-account assumptions.\
  **Inspect** — [`server/drivers/codex-device-auth.ts`](server/drivers/codex-device-auth.ts) · [`server/drivers/codex.ts`](server/drivers/codex.ts)\
  **Checks** — [`server/drivers/codex-device-auth.test.ts`](server/drivers/codex-device-auth.test.ts) · [`server/drivers/codex.test.ts`](server/drivers/codex.test.ts)\
  **Upstream** — [`c2fe3f84b`](https://github.com/milind-soni/OpenMausBot/commit/c2fe3f84b4831b50ee68c33a3f58d404b2447724)

- **ID 88 · OpenCode and Devin steering** — Hold\
  Defer OpenCode’s new _session/steering capability until supported CLI versions and cancellation receipts are proven. No independent Devin patch is established here. Changes how follow-ups are delivered. A missing response cannot be treated as proof of non-delivery.\
  **Inspect** — [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts) · [`server/drivers/acp/opencode-go.ts`](server/drivers/acp/opencode-go.ts)\
  **Checks** — [`server/drivers/acp/opencode-go.test.ts`](server/drivers/acp/opencode-go.test.ts) · [`server/steer-queue.test.ts`](server/steer-queue.test.ts)\
  **Upstream** — [`fe05cff80`](https://github.com/milind-soni/OpenMausBot/commit/fe05cff8094396699864303022bb68b842f2f926)

- **ID 132 · Provider isolation and steering** — Keep\
  Protect the existing Pi session-file and cursor flow and Codex exclusions. Audit audience separation before considering a new persisted Pi directory layout. Upstream adds Pi storage machinery absent here. Moving roots can strand valid sessions. Avoid a blanket provider profile migration.\
  **Inspect** — [`server/drivers/pi.ts`](server/drivers/pi.ts) · [`server/drivers/codex-tool-surface.ts`](server/drivers/codex-tool-surface.ts)\
  **Checks** — [`server/drivers/pi.test.ts`](server/drivers/pi.test.ts) · [`server/drivers/codex.test.ts`](server/drivers/codex.test.ts)\
  **Upstream** — [`26edd8dc1`](https://github.com/milind-soni/OpenMausBot/commit/26edd8dc124ba584d64fa44788e29f34af6adfb0)

### 9.6 Provider options and startup

- **ID 80 · Platform and engine updates** — Exclude\
  Skip this representative change. It directs non-Ubuntu Wayland users to a hosted desktop and provides no isolated provider fix. Keep existing Wayland requirements, Linux control settings and provider defaults.\
  **Inspect** — [`electron/capabilities.cjs`](electron/capabilities.cjs) · [`src/components/LinuxLocalControl.tsx`](src/components/LinuxLocalControl.tsx)\
  **Checks** — [`electron/capabilities.test.mjs`](electron/capabilities.test.mjs)\
  **Upstream** — [`3d3d46cfd`](https://github.com/milind-soni/OpenMausBot/commit/3d3d46cfd4bb7548b4fa220e86d68010e849ef6d)

- **ID 126 · New provider options** — Hold\
  Hold. The representative patch adds an image provider with MCP sign-in and new catalog entries. Media is paused. No new credentials, model menu entries, dependencies or catalog growth.\
  **Inspect** — [`server/drivers/agents-mcp.ts`](server/drivers/agents-mcp.ts) · [`server/generated-image.ts`](server/generated-image.ts)\
  **Checks** — [`server/generated-image.test.ts`](server/generated-image.test.ts) · [`server/drivers/agents-schema.test.ts`](server/drivers/agents-schema.test.ts)\
  **Upstream** — [`91ce2658d`](https://github.com/milind-soni/OpenMausBot/commit/91ce2658ddef7a20e7f1d9462b86ec9ea4861d11)

## 10. Voice, images and media

The owner paused the entire category. Keep current contracts working. Exclude the corresponding portions of cross-category patches even when the request that exposes the issue is text-only. Ordinary attachment integrity and transport of existing text events remain independent.

### 10.1 Speech and dictation

- **ID 86 · Composer, files and voice** — Hold\
  Keep voice choices and dictation unchanged. Preserve ordinary draft and text handling separately. Voice is on hold. Do not import the upstream live-call options.\
  **Inspect** — [`src/components/Composer.tsx`](src/components/Composer.tsx) · [`shared/live-call.ts`](shared/live-call.ts)\
  **Checks** — [`src/components/Composer.dictation.test.ts`](src/components/Composer.dictation.test.ts) · [`shared/live-call.test.ts`](shared/live-call.test.ts)\
  **Upstream** — [`13a3e8e4a`](https://github.com/milind-soni/OpenMausBot/commit/13a3e8e4a197f2318f5f7952c1e3c5f05fcb50fd)

- **ID 115 · Additional model and voice choices** — Hold\
  No new model, playback or media selection. Do not import a catalog filter as a media feature. The example diff changes local model visibility. Hold for both media and provider compatibility.\
  **Inspect** — [`server/drivers/local-inject.ts`](server/drivers/local-inject.ts)\
  **Checks** — [`server/drivers/local-inject.test.ts`](server/drivers/local-inject.test.ts)\
  **Upstream** — [`e69543a17`](https://github.com/milind-soni/OpenMausBot/commit/e69543a17ca1afdf2d52fe2ab36033fd1425b30b)

### 10.2 Image history and model capabilities

- **ID 37 · Grok ACP image history** — Hold\
  Leave historical image and current attachment capability handling unchanged. The earlier replay exception is a media behavior change, even if a later user message is text only.\
  **Inspect** — [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts) · [`server/drivers/acp/grok.ts`](server/drivers/acp/grok.ts)\
  **Checks** — [`server/drivers/acp/acp.test.ts`](server/drivers/acp/acp.test.ts)\
  **Upstream** — [`0dc16e954`](https://github.com/milind-soni/OpenMausBot/commit/0dc16e954ec7590e2a10b973ee360b0559c218b4)

- **ID 94 · Catalogs and media** — Hold\
  Keep the media group deferred. The linked catalog patch is specific to a driver and does not justify new provider support. No catalog expansion, image capability promotion or media dependencies.\
  **Inspect** — [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts)\
  **Checks** — [`server/drivers/acp/acp.test.ts`](server/drivers/acp/acp.test.ts)\
  **Upstream** — [`12c5d0f42`](https://github.com/milind-soni/OpenMausBot/commit/12c5d0f4272f57ea9915cfc08f896751a84108fe)

### 10.3 Pointing and local recording

- **ID 106 · Pointing and local speech** — Hold\
  Exclude screen pointing, speech downloads and microphone additions. No new recording permissions, native helpers or runtime assets.\
  **Inspect** — [`electron/main.mjs`](electron/main.mjs)\
  **Checks** — [`electron/remote-microphone-permission.node-test.mjs`](electron/remote-microphone-permission.node-test.mjs)\
  **Upstream** — [`1afc4f669`](https://github.com/milind-soni/OpenMausBot/commit/1afc4f6695a3481808a92fc955c05d065a37a89e)

## 11. Connected applications

Use the user’s current connectors, private webhook ingress and account selection. Check both bot and room visibility on the resulting normalized target. Preserve the same response for missing and inaccessible objects. App cards do not speak for the person typing into chat. The two additional account and redirect observations need owner affirmation before any implementation. Draft mail must never be sent implicitly.

### 11.1 Calendar, email and account selection

- **ID 92 · Late sign-in result on a dismissed or changed account card** — Owner review\
  Additional finding for separate approval. Re-read the current account card after a delayed status or sign-in result. Discard stale responses before changing it or resuming work. Accept fresh revocations. Retain the local vault and account selector. A delayed result could undo dismissal or a newer alias. Test dismissal, relabeling, revocation and exactly one resume using fake accounts. No new Bitwarden dependency or login flow. Keep index.ts within its current size limit.\
  **Inspect** — [`server/index.ts`](server/index.ts) · [`server/composio.ts`](server/composio.ts) · [`server/routes/vault.ts`](server/routes/vault.ts)\
  **Checks** — [`server/index.test.ts`](server/index.test.ts) · [`server/composio.test.ts`](server/composio.test.ts) · [`src/lib/connector-poll.test.ts`](src/lib/connector-poll.test.ts)\
  **Upstream** — [`09805bb19`](https://github.com/milind-soni/OpenMausBot/commit/09805bb19905216cf513f9cb567ded3a14f4281d) · [`ac6d26655`](https://github.com/milind-soni/OpenMausBot/commit/ac6d26655dd7600753dd16ad19375dba67629ced) · [`82097dbdf`](https://github.com/milind-soni/OpenMausBot/commit/82097dbdf18a47e8f96ecbba442301647adc41fd)

- **ID 105 · Optional calendar and mail draft integrations** — Hold\
  Keep authorized Gmail and Google Calendar behavior. New read-only iCloud Calendar access or editable Gmail draft cards would require an explicit account choice, new UI and separate review. No implicit connection, additional scopes, automatic sending or calendar writes. Verify account switching and revoked access before a new adapter. A draft must remain unsent.\
  **Inspect** — [`server/auto-approve.ts`](server/auto-approve.ts) · [`server/app-triggers.ts`](server/app-triggers.ts) · [`server/host/proactive.ts`](server/host/proactive.ts) · [`server/connector-app-tools.ts`](server/connector-app-tools.ts)\
  **Checks** — [`server/app-triggers.test.ts`](server/app-triggers.test.ts) · [`server/auto-approve.test.ts`](server/auto-approve.test.ts) · [`server/connector-app-tools.test.ts`](server/connector-app-tools.test.ts)\
  **Upstream** — [`96948d7b4`](https://github.com/milind-soni/OpenMausBot/commit/96948d7b4af4a4c16e3a34e3f26c8745ccd52b57) · [`778262b8f`](https://github.com/milind-soni/OpenMausBot/commit/778262b8fb8f025ba676d0c8cafcef25dfc85c29)

### 11.2 GitHub triggers and webhooks

- **ID 22 · Visibility on webhook creation, actions and partial edits** — Fix · A · High priority\
  Check visibility on webhook creation and before test, rotation, update or deletion. On partial edits, validate the final normalized bot and room including retained fields. Preserve the current address and list checks. A standalone patch misses two upstream prerequisites. Cover hidden and missing targets, unchanged fields and concurrent visibility loss. Retain admin gates and identical missing-target responses. No new listener.\
  **Candidate** — [`server/routes/webhooks.ts`](server/routes/webhooks.ts) · [`server/webhooks.ts`](server/webhooks.ts)\
  **Inspect** — [`server/bot-visibility.ts`](server/bot-visibility.ts) · [`server/request-auth.ts`](server/request-auth.ts)\
  **Checks** — [`server/routes/webhooks.test.ts`](server/routes/webhooks.test.ts) · [`server/webhooks.test.ts`](server/webhooks.test.ts) · [`server/request-auth.test.ts`](server/request-auth.test.ts)\
  **Upstream** — [`3ac7ae16e`](https://github.com/milind-soni/OpenMausBot/commit/3ac7ae16e927cc0b9b64d6f29b0188a791f87d23) · [`96cbfcd13`](https://github.com/milind-soni/OpenMausBot/commit/96cbfcd1380e398f49625c7f5388d3d5bc6f1aee) · [`af6eb9908`](https://github.com/milind-soni/OpenMausBot/commit/af6eb99087bd19001d4586a88f4bde7c2afa1c69)

- **ID 116 · Signed GitHub deliveries through authorized connections** — Hold\
  Only consider signed GitHub deliveries through existing authorized webhook connectivity. Use the isolated webhook receiver and replay protection. Existing app trigger setup assumes managed mode and cannot serve as a new dependency. Hold new event sources. Test invalid signatures, duplicate deliveries, rotation and at most one authorized run if separately selected. No public control endpoint, hosted broker or automatic outbound action.\
  **Inspect** — [`server/webhook-ingress.ts`](server/webhook-ingress.ts) · [`server/webhooks.ts`](server/webhooks.ts) · [`server/webhook-address.ts`](server/webhook-address.ts) · [`server/app-trigger-host.ts`](server/app-trigger-host.ts)\
  **Checks** — [`server/webhook-ingress.test.ts`](server/webhook-ingress.test.ts) · [`server/webhook-idempotency.test.ts`](server/webhook-idempotency.test.ts)\
  **Upstream** — [`08f12726e`](https://github.com/milind-soni/OpenMausBot/commit/08f12726e34287f172624aa95118cdcbd0c35df0) · [`8d1ef0d69`](https://github.com/milind-soni/OpenMausBot/commit/8d1ef0d6965d1befe2c11a76f31ebc790cb47574)

### 11.3 Application messages and file delivery

- **ID 99 · Authenticated connector redirects and file delivery** — Owner review\
  Additional finding for separate approval. Inspect authenticated connector API requests and refuse redirects where they carry keys. Retain user-facing browser sign-in. Keep any new outgoing file feature separate. Use two fake origins and check that only the configured API receives a request. File delivery needs explicit account, uploader, conversation and destination checks before staging. No arbitrary host paths or new broker.\
  **Inspect** — [`server/connector-proxy.ts`](server/connector-proxy.ts) · [`server/composio.ts`](server/composio.ts) · [`server/composio-session.ts`](server/composio-session.ts) · [`server/composio-project.ts`](server/composio-project.ts)\
  **Checks** — [`server/connector-proxy.test.ts`](server/connector-proxy.test.ts) · [`server/composio.test.ts`](server/composio.test.ts) · [`server/composio-auth-configs.test.ts`](server/composio-auth-configs.test.ts)\
  **Upstream** — [`3f102137a`](https://github.com/milind-soni/OpenMausBot/commit/3f102137a467124363f758481e8d832304288a7c) · [`0356137ac`](https://github.com/milind-soni/OpenMausBot/commit/0356137ac574327a36599d006278e862d7021585) · [`ba42f1264`](https://github.com/milind-soni/OpenMausBot/commit/ba42f1264d235eabbd6b49613490239ca5cbd9b5)

- **ID 162 · Keep app instructions separate from typed messages** — Fix · B · High priority\
  Include the app card message ID in the existing queue grouping key alongside the sender and origin. Keep same-card batching where already allowed. Preserve incident, unattended, peer and call distinctions. Check both orders of app and human messages, two distinct cards, same-card batching, restart and a simultaneous move. No new send route. Integrate with 146 before exposing 154.\
  **Candidate** — [`server/steer-queue.ts`](server/steer-queue.ts)\
  **Inspect** — [`server/routes/bot-messages.ts`](server/routes/bot-messages.ts) · [`server/admission.ts`](server/admission.ts)\
  **Checks** — [`server/steer-queue.test.ts`](server/steer-queue.test.ts) · [`server/routes/bot-messages-apps.test.ts`](server/routes/bot-messages-apps.test.ts) · [`server/chat-followups-restart.test.ts`](server/chat-followups-restart.test.ts)\
  **Upstream** — [`ddc60dd8d`](https://github.com/milind-soni/OpenMausBot/commit/ddc60dd8d3c1606c8e62727ebb974acb78364d7d)

## 12. Application creation and publishing

Preserve the existing local app viewer, frame isolation and publication controls. Test a genuine parent-requested preview and an untrusted redirect separately. No broad navigation exception, privileged window, automatic shortcut installation, hosted publication or template execution. An explicit, destination-specific decision is still required to publish.

### 12.1 Saved local apps

- **ID 74 · Local saved pages and desktop integration** — Hold\
  Keep existing page and app preview. A future local-only saved page may reuse the current authorized viewer if ownership and revocation can be rechecked. Do not pull in desktop shortcut installers, new privileged windows or automatic execution. The upstream commit is too broad for a direct port.\
  **Inspect** — [`shared/app-frame/bridge.ts`](shared/app-frame/bridge.ts) · [`src/components/app/app-frame-host.ts`](src/components/app/app-frame-host.ts) · [`electron/main.mjs`](electron/main.mjs)\
  **Checks** — [`shared/app-frame/bridge.test.ts`](shared/app-frame/bridge.test.ts) · [`electron/app-frame-guard.node-test.mjs`](electron/app-frame-guard.node-test.mjs)\
  **Upstream** — [`cb72ca1c5`](https://github.com/milind-soni/OpenMausBot/commit/cb72ca1c52348db5e3a502c8c08ef11cff7b0a17)

### 12.2 Previews, templates and publication

- **ID 129 · Authorized application previews** — Check\
  Reproduce an authorized preview failure first. Only consider an exact parent-initiated preview exception if the current frame check rejects a valid local preview. No broad navigation allowance or publishing behavior change. Keep opaque frames isolated. External publication still requires explicit approval.\
  **Inspect** — [`electron/app-frame-guard.mjs`](electron/app-frame-guard.mjs) · [`src/components/PublishedPageCard.tsx`](src/components/PublishedPageCard.tsx) · [`server/routes/published-pages.ts`](server/routes/published-pages.ts)\
  **Checks** — [`electron/app-frame-guard.node-test.mjs`](electron/app-frame-guard.node-test.mjs) · [`server/routes/published-pages.test.ts`](server/routes/published-pages.test.ts) · [`src/components/ComputerPanel.simple.test.ts`](src/components/ComputerPanel.simple.test.ts)\
  **Upstream** — [`89c8a22a4`](https://github.com/milind-soni/OpenMausBot/commit/89c8a22a4454ca5102d97b547a927c4addeaaeb9)

## 13. Mobile and companion devices

The only direct candidates here are 164 and 171. Work inside the existing private Companion transport. Retain current timeout budgets, bearer handling, per-device revocation, viewer access and native controls. A crashed Companion must not acquire new launch intent. The earlier timer fix assumes overlapping pairing windows absent here. Preserve Android identity and separate core checks from device and release qualification.

### 13.1 Pairing and viewer access

- **ID 21 · Pairing replay timers** — Keep\
  Keep existing replay cancellation on openPairing and closePairing. Upstream permits overlapping renewals. That path is absent here. Use a fake clock to cross two expiry times. Check replacement, expired credentials, revocation and unchanged device count. Do not introduce another pairing mode.\
  **Inspect** — [`companion/src/devices.ts`](companion/src/devices.ts)\
  **Checks** — [`companion/test/devices.test.ts`](companion/test/devices.test.ts)\
  **Upstream** — [`9d81037b0`](https://github.com/milind-soni/OpenMausBot/commit/9d81037b0d957e50e2edd865b4508e58285fcdf0)

- **ID 55 · Viewer link handling** — Keep\
  Keep the current viewer. The single fallback requires a ready preview without a live target. Current VPS readiness supplies a live target, so the fallback appears dormant. Check the active viewer path, native early return, relative and loopback handles, stale closes and replacement leases. No new external navigation or token in a URL.\
  **Inspect** — [`src/components/computer-takeover.ts`](src/components/computer-takeover.ts) · [`server/routes/desktop-viewer.ts`](server/routes/desktop-viewer.ts) · [`src/lib/local-computer.ts`](src/lib/local-computer.ts) · [`src/components/ComputerPanel.tsx`](src/components/ComputerPanel.tsx)\
  **Checks** — [`src/components/computer-takeover.test.ts`](src/components/computer-takeover.test.ts) · [`server/routes/desktop-viewer.test.ts`](server/routes/desktop-viewer.test.ts) · [`electron/desktop-viewer.node-test.mjs`](electron/desktop-viewer.node-test.mjs) · [`src/components/ComputerPanel.simple.test.ts`](src/components/ComputerPanel.simple.test.ts)\
  **Upstream** — [`b287a1f32`](https://github.com/milind-soni/OpenMausBot/commit/b287a1f32231379ee0b3e5655d69bf05ddbed9dd)

- **ID 66 · First-tap keyboard behavior and private routes** — Check\
  Confirm first-tap keyboard behavior on an authorized touch fixture. The linked patch concerns keyboard focus. The separate port patches require absent listener plumbing. Exercise delayed probes, scrolling, IME, read-only views and duplicate input. No new listener, private port or routing change.\
  **Inspect** — [`src/components/browser/StreamSurface.tsx`](src/components/browser/StreamSurface.tsx) · [`src/lib/browser-control.ts`](src/lib/browser-control.ts) · [`server/browser/viewers/popups.ts`](server/browser/viewers/popups.ts)\
  **Checks** — [`src/components/browser/StreamSurface.test.ts`](src/components/browser/StreamSurface.test.ts) · [`src/lib/browser-control.test.ts`](src/lib/browser-control.test.ts) · [`server/browser/viewers/stream-v2.e2e.test.ts`](server/browser/viewers/stream-v2.e2e.test.ts)\
  **Upstream** — [`ca6f01af7`](https://github.com/milind-soni/OpenMausBot/commit/ca6f01af7f602d235bacce7e0d51b1a2a4f0b790) · [`09d26a85e`](https://github.com/milind-soni/OpenMausBot/commit/09d26a85ef7d60cdff9044de7ef758d53e9c1d02) · [`e504dafb8`](https://github.com/milind-soni/OpenMausBot/commit/e504dafb802f02a17151791ddc4ad3d211a5137e)

- **ID 164 · Limit buffered viewer data while control is being checked** — Fix · A\
  During the existing lease check, enforce the current 64 KiB cap on initial upgrade bytes and all later chunks together. Drop buffered data and listeners on overflow. Recheck session and device eligibility before connecting. Test exactly 65,536 bytes and one more, initial and split frames, late authorization, disconnection, revocation and ordered delivery. Preserve current private routes and viewer ownership.\
  **Candidate** — [`companion/src/viewer-relay.ts`](companion/src/viewer-relay.ts)\
  **Inspect** — [`companion/src/proxy.ts`](companion/src/proxy.ts)\
  **Checks** — [`companion/test/viewer-relay.test.ts`](companion/test/viewer-relay.test.ts)\
  **Upstream** — [`c82a6c929`](https://github.com/milind-soni/OpenMausBot/commit/c82a6c929d0c74c807f4b1c56a9acaea5652de09)

### 13.2 Reconnects, uploads and crash recovery

- **ID 109 · Android Platform Tools verification** — Check\
  Inspect the current Platform Tools provenance and manually configured overrides only. A platform pin change requires separate evidence and authorization. No download, workflow, SDK or package identity change is planned. Verify platform provenance first. Test digest refusal before extraction in a disposable build. Keep release triggers intact and exclude runtime updates.\
  **Inspect** — [`scripts/prepare-android-tools.mjs`](scripts/prepare-android-tools.mjs) · [`electron/android-device.mjs`](electron/android-device.mjs)\
  **Checks** — [`electron/android-device.test.mjs`](electron/android-device.test.mjs) · [`src/components/AndroidDevicePanel.usb.test.ts`](src/components/AndroidDevicePanel.usb.test.ts)\
  **Upstream** — [`45bae9b8a`](https://github.com/milind-soni/OpenMausBot/commit/45bae9b8af5ecaa7b868d87dd02be5a344f2bbaf)

- **ID 171 · Large multilingual events and slow uploads** — Fix · C\
  Reuse the existing write callback for scrubbed UTF-8 events and bound stalled streams. Refresh the upload timer on progress and completion. Keep existing per-route limits and stop the timer permanently on early response. Check large Hindi and emoji events followed by heartbeats, slow progress, a stalled upload, early reply, disconnect and revocation. Keep event redaction and ordering. Coordinate test cases with 170.\
  **Candidate** — [`companion/src/proxy.ts`](companion/src/proxy.ts)\
  **Checks** — [`companion/test/proxy-response.test.ts`](companion/test/proxy-response.test.ts) · [`companion/test/proxy.test.ts`](companion/test/proxy.test.ts) · [`companion/test/large-json.test.ts`](companion/test/large-json.test.ts)\
  **Upstream** — [`803df6493`](https://github.com/milind-soni/OpenMausBot/commit/803df6493a6570edeb4988c790cbc7d2277e4380)

- **ID 172 · Automatic Companion restart after a crash** — Hold\
  Keep current launch and exit behavior. The current app clears launch intent after exit and already retries initial start failures. Restarting a crashed Companion would reopen access and needs a separate decision. If selected later, use bounded retries only for an explicitly enabled local process. Verify stop, revocation, shutdown, route change and stale launch generation. No hosted recovery or change to power policy.\
  **Inspect** — [`electron/main.mjs`](electron/main.mjs) · [`electron/companion.mjs`](electron/companion.mjs) · [`electron/companion-autostart.mjs`](electron/companion-autostart.mjs)\
  **Checks** — [`electron/companion-autostart.node-test.mjs`](electron/companion-autostart.node-test.mjs) · [`electron/companion-entry.test.mjs`](electron/companion-entry.test.mjs)\
  **Upstream** — [`f5682a05d`](https://github.com/milind-soni/OpenMausBot/commit/f5682a05d98da77296e40a8270b0705ff51746c9)

### 13.3 Mobile features

- **ID 102 · Home-screen widgets and mobile Inbox changes** — Hold\
  Keep current chat widgets and Android Inbox ordering. Native home-screen widgets, suggestions and a unified Inbox each require a compatible client and separate visibility review. Verify per-thread visibility and revocation before exposing content outside the app. Voice and read-aloud remain on hold.\
  **Inspect** — [`companion/src/routes.ts`](companion/src/routes.ts) · [`server/bot-visibility.ts`](server/bot-visibility.ts) · [`server/chat-widgets.ts`](server/chat-widgets.ts) · [`android/core/src/main/kotlin/com/openmausbot/companion/core/ThreadNavigation.kt`](android/core/src/main/kotlin/com/openmausbot/companion/core/ThreadNavigation.kt)\
  **Checks** — [`companion/test/routes.test.ts`](companion/test/routes.test.ts) · [`server/bot-visibility.test.ts`](server/bot-visibility.test.ts) · [`server/chat-widgets.test.ts`](server/chat-widgets.test.ts)\
  **Upstream** — [`3e4e9d24e`](https://github.com/milind-soni/OpenMausBot/commit/3e4e9d24e40949d2f51f9cb5df023a892d1d494c) · [`560382e04`](https://github.com/milind-soni/OpenMausBot/commit/560382e04ee14f8afaac0c9070ca272779b49e14) · [`bb36fbc6c`](https://github.com/milind-soni/OpenMausBot/commit/bb36fbc6cb00e3608b5682432e479de6931ec0db)

## 14. Security, permissions and credentials

Check the person’s decision before early approval shortcuts. Retain strict provider, server, tool and instance identities, existing permission levels and outbound rules. Test both the advertised event endpoint and the actual HTTP redirect behavior. A refusal may require an owner-managed service to provide its final URL. Do not silently rewrite settings. Both existing sandbox-specific branches are outside scope.

### 14.1 Sandbox and command safety

- **ID 1 · Existing Linux bot sandbox filter** — Exclude · High priority\
  Exclude the upstream filter change. Keep all existing activation rules, profiles and process boundaries exactly as they are. The upstream patch alters a filter for already boxed processes. It does not install a host sandbox. This decision leaves its box-specific hardening unported.\
  **Inspect** — [`server/bot-box/detect.ts`](server/bot-box/detect.ts) · [`server/bot-box/box.ts`](server/bot-box/box.ts) · [`server/bot-box/seccomp.ts`](server/bot-box/seccomp.ts)\
  **Checks** — [`server/bot-box/seccomp.test.ts`](server/bot-box/seccomp.test.ts)\
  **Upstream** — [`a1b649aea`](https://github.com/milind-soni/OpenMausBot/commit/a1b649aea9a26f8e90d24962ae73052bd3f455f7)

- **ID 3 · Credential broker inside the existing bot sandbox** — Exclude · High priority\
  Keep the box-only credential broker outside this plan. The caller is tied to the existing conditional box path. This is separate from retained MCP HTTP transport. No sandbox or broker behavior changes under the current boundary.\
  **Inspect** — [`server/bot-box/broker.ts`](server/bot-box/broker.ts) · [`server/bot-box/box.ts`](server/bot-box/box.ts)\
  **Checks** — [`server/bot-box/broker.test.ts`](server/bot-box/broker.test.ts)\
  **Upstream** — [`57837c9aa`](https://github.com/milind-soni/OpenMausBot/commit/57837c9aa894891bdc5b424c04801739e93f1657)

- **ID 30 · Shell safety parser** — Check\
  Compare the existing parser to upstream’s nested-expression and later heredoc handling. Limit any fix to understanding the actual command before the same policy runs. Leave approval modes, shell execution and OS isolation unchanged. Ensure normal quoted expressions and here-documents retain their meaning.\
  **Inspect** — [`server/safety-floor.ts`](server/safety-floor.ts)\
  **Checks** — [`server/safety-floor.test.ts`](server/safety-floor.test.ts) · [`server/safety-floor-gate.test.ts`](server/safety-floor-gate.test.ts)\
  **Upstream** — [`dfe3b0fee`](https://github.com/milind-soni/OpenMausBot/commit/dfe3b0fee3db3e0fc38dd2581ac2df698591261a)

- **ID 117 · Sandbox and endpoint safety** — Exclude\
  Keep the fork’s stricter endpoint checks. The representative diff concerns image-generation address handling. Neither that path nor the box is included. No change to the private network policy, sandbox or media path.\
  **Inspect** — [`shared/image-generation.ts`](shared/image-generation.ts) · [`server/bot-box/broker.ts`](server/bot-box/broker.ts)\
  **Checks** — [`shared/image-generation.test.ts`](shared/image-generation.test.ts) · [`server/bot-box/broker.test.ts`](server/bot-box/broker.test.ts)\
  **Upstream** — [`7fcaa4546`](https://github.com/milind-soni/OpenMausBot/commit/7fcaa4546ba7ba0b37e58e5b17755cf1aa4debff)

### 14.2 Human decisions and inherited permissions

- **ID 124 · Saved tool grants** — Check\
  Preserve canonical tool and server identities. Check aliases for ambiguity during the question-routing fix without expanding saved grants. A short or flattened name must never confer permission across two servers.\
  **Inspect** — [`server/auto-approve.ts`](server/auto-approve.ts) · [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts) · [`server/drivers/chat-tool-approval.ts`](server/drivers/chat-tool-approval.ts)\
  **Checks** — [`server/auto-approve.test.ts`](server/auto-approve.test.ts) · [`server/drivers/acp/approval-matrix.test.ts`](server/drivers/acp/approval-matrix.test.ts)\
  **Upstream** — [`fe586cfbb`](https://github.com/milind-soni/OpenMausBot/commit/fe586cfbb6fd80f6b1ac24b7a59031224a201800)

- **ID 133 · Approval inheritance** — Keep\
  Keep the existing delegation contract. Compare parent, child, account and recipient scopes in regression tests before considering a narrower change. Do not import upstream approval defaults, implicit grant inheritance or an expanded automatic mode.\
  **Inspect** — [`server/auto-approve.ts`](server/auto-approve.ts) · [`server/coordinator.ts`](server/coordinator.ts)\
  **Checks** — [`server/peer-approval.test.ts`](server/peer-approval.test.ts) · [`server/approval-mode.test.ts`](server/approval-mode.test.ts)\
  **Upstream** — [`72abd6094`](https://github.com/milind-soni/OpenMausBot/commit/72abd60945133b781b2641e8d685f3e4e5c2b34f)

- **ID 149 · Route human questions through existing approval controls** — Fix · A · High priority\
  Recognize genuine human questions before either early ACP approval path and before Full access. Suppress durable and session grants for the question. Match canonical tool identity, using flattened names or summaries only to require human review. Test actual ACP titles, Run-prefixed summaries, interaction IDs, same-named servers, existing saved grants and every mode. Preserve canonical grants and outbound checks. Never derive permission from descriptive text.\
  **Candidate** — [`server/auto-approve.ts`](server/auto-approve.ts) · [`server/index.ts`](server/index.ts) · [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts) · [`server/provider-tool-allow.ts`](server/provider-tool-allow.ts)\
  **Checks** — [`server/auto-approve.test.ts`](server/auto-approve.test.ts) · [`server/drivers/acp/approval-matrix.test.ts`](server/drivers/acp/approval-matrix.test.ts) · [`server/provider-tool-allow.test.ts`](server/provider-tool-allow.test.ts) · [`server/approval-mode.test.ts`](server/approval-mode.test.ts) · [`server/drivers/acp/acp.test.ts`](server/drivers/acp/acp.test.ts)\
  **Upstream** — [`35d00fa37`](https://github.com/milind-soni/OpenMausBot/commit/35d00fa37d8f98ac6eea33b2bacd0aa3c2bc216f)

### 14.3 Credential destinations

- **ID 2 · Match the configured origin in the MCP event handshake** — Fix · A · High priority\
  Resolve the endpoint named during the older MCP event stream handshake against the configured server. Require the same scheme, host and effective port. Pair with 150. Retain relative links, protected local routes, cancellation, proxy handling and timeouts. A misconfigured off-origin endpoint would now fail.\
  **Candidate** — [`server/mcp-http.ts`](server/mcp-http.ts)\
  **Checks** — [`server/mcp-http.test.ts`](server/mcp-http.test.ts) · [`server/mcp-http-framing.test.ts`](server/mcp-http-framing.test.ts)\
  **Upstream** — [`eb5eabc5f`](https://github.com/milind-soni/OpenMausBot/commit/eb5eabc5f1bd823a1de459bd71f70603721cc1a4)

- **ID 39 · Model endpoint redirects** — Check\
  Refuse automatic redirects on the authenticated model-list request only. Keep configured models and existing discovery fallback. Verify owner-managed endpoints that intentionally redirect. No provider, account or model settings change.\
  **Inspect** — [`server/drivers/codex-catalog.ts`](server/drivers/codex-catalog.ts)\
  **Checks** — [`server/drivers/codex-catalog.test.ts`](server/drivers/codex-catalog.test.ts)\
  **Upstream** — [`79e2bbef1`](https://github.com/milind-soni/OpenMausBot/commit/79e2bbef1bce49c416e069c0291360ddadf5e630)

- **ID 150 · Prevent credential-bearing MCP redirects** — Fix · A · High priority\
  Refuse redirects on configured MCP POST, SSE GET and session DELETE requests. Pair with 2. Trace injected fetch and proxy behavior. Abort the stream and release listeners on a rejected handshake. Test two fake origins, all three methods, cancellation and cleanup. An owner-managed redirect might require its final URL. Document the conflict and never rewrite a saved URL or follow a redirect with credentials.\
  **Candidate** — [`server/mcp-http.ts`](server/mcp-http.ts)\
  **Checks** — [`server/mcp-http.test.ts`](server/mcp-http.test.ts) · [`server/mcp-http-framing.test.ts`](server/mcp-http-framing.test.ts)\
  **Upstream** — [`726fc2438`](https://github.com/milind-soni/OpenMausBot/commit/726fc2438c410f4c12f4fb94f7ba23cb35171c43)

### 14.4 Thread paths and links

- **ID 6 · Validate thread identifiers before log cleanup** — Fix · A · High priority\
  Validate the existing thread identifier before deriving a log path. Refuse invalid candidates locally in the cleanup loop. Compare all valid legacy IDs and preserve active, pending and unread thread exceptions. No directory scans or format migration.\
  **Candidate** — [`server/thread-retention.ts`](server/thread-retention.ts)\
  **Checks** — [`server/thread-retention.test.ts`](server/thread-retention.test.ts)\
  **Upstream** — [`b59082762`](https://github.com/milind-soni/OpenMausBot/commit/b590827622b1d45e16013e97ab6890b588762d05)

- **ID 7 · Reject embedded credentials in conversation links** — Fix · A · High priority\
  Reject URLs with embedded credentials in the shared link parser and keep ordinary HTTP and HTTPS behavior. Check native and web parity separately. Do not change paired-device protocol or open an external URL in tests.\
  **Candidate** — [`shared/thread-link.ts`](shared/thread-link.ts)\
  **Checks** — [`shared/thread-link.test.ts`](shared/thread-link.test.ts) · [`server/thread-link.test.ts`](server/thread-link.test.ts)\
  **Upstream** — [`d146fa93b`](https://github.com/milind-soni/OpenMausBot/commit/d146fa93be7fb1a0b5dd428dcdc34c4a099c5468)

### 14.5 Vaults, parsing and one-time passwords

- **ID 14 · Quoted values with trailing comments** — Fix · A\
  Parse trailing comments after quoted values without stripping a literal hash. Combine with the empty-value and bounded scanning follow-ups in 194. Keep escapes, last valid value and the preview flow. Only synthetic secrets belong in tests.\
  **Candidate** — [`src/lib/vault.ts`](src/lib/vault.ts)\
  **Checks** — [`src/lib/vault.test.ts`](src/lib/vault.test.ts)\
  **Upstream** — [`1b841cbdb`](https://github.com/milind-soni/OpenMausBot/commit/1b841cbdb6ae2dc78e6b3c66b49516b938f98a95)

- **ID 36 · Compatibility checks on new one-time-password secrets** — Check\
  Validate incomplete Base32 input on new secret entry only. Compare the later compatibility fix before altering parsing. The stored-secret read path shares decoding. Do not invalidate existing valid saved credentials, rewrite secrets or log their values.\
  **Inspect** — [`server/totp.ts`](server/totp.ts)\
  **Checks** — [`server/totp.test.ts`](server/totp.test.ts)\
  **Upstream** — [`65f33fccb`](https://github.com/milind-soni/OpenMausBot/commit/65f33fccb3ef0ec8ac6cc89c2708edd334f6d1c4)

- **ID 44 · Vault diagnostics for supported integrations** — Hold\
  Retain the local SDK’s known-error mapping. The upstream example is in a different CLI adapter absent from OpenBot. Do not add the absent adapter. Verify safe diagnostics only where the equivalent retained path exists.\
  **Inspect** — [`server/onepassword.ts`](server/onepassword.ts)\
  **Checks** — [`server/onepassword.test.ts`](server/onepassword.test.ts)\
  **Upstream** — [`cf3a6c319`](https://github.com/milind-soni/OpenMausBot/commit/cf3a6c3197b08d46db9cb905ed644da7d5c0184b)

- **ID 123 · Vault and providers** — Hold\
  No change to certificate trust, provider settings or vault limits. The representative change assumes a Bitwarden CLI integration. Do not widen child environment permissions or install an additional credential tool.\
  **Inspect** — [`server/onepassword.ts`](server/onepassword.ts) · [`server/vault-store.ts`](server/vault-store.ts)\
  **Checks** — [`server/onepassword.test.ts`](server/onepassword.test.ts) · [`server/vault-store.test.ts`](server/vault-store.test.ts)\
  **Upstream** — [`35a67d447`](https://github.com/milind-soni/OpenMausBot/commit/35a67d44757a3cce1906b5a4442c7ca86539e0ee)

- **ID 194 · Skip empty Vault entries with comments** — Fix · A\
  Preserve separator whitespace until comment recognition. Skip blank values followed by comments. Use the later linear parser fix together with 14. Keep an adjacent literal hash intact. Verify long and malformed lines without writing real vault data.\
  **Candidate** — [`src/lib/vault.ts`](src/lib/vault.ts)\
  **Checks** — [`src/lib/vault.test.ts`](src/lib/vault.test.ts)\
  **Upstream** — [`f1e850786`](https://github.com/milind-soni/OpenMausBot/commit/f1e8507869602832bd542ede897e96a9a4cd18bf)

### 14.6 Secret redaction and logs

- **ID 134 · Secret redaction** — Keep\
  Retain existing bounded scans and idempotent redaction. Use these as the baseline for the overlap change. A different match order must not produce repeated masking, excessive scan cost or weaker coverage.\
  **Inspect** — [`shared/redact.ts`](shared/redact.ts)\
  **Checks** — [`shared/redact-linear.test.ts`](shared/redact-linear.test.ts) · [`server/redact.test.ts`](server/redact.test.ts)\
  **Upstream** — [`60ba1c0df`](https://github.com/milind-soni/OpenMausBot/commit/60ba1c0df9e82510b3b1a61b70e6c947f46a0a3f)

- **ID 141 · Preserve full masking when secret matches overlap** — Fix · A · High priority\
  Compute overlapping sensitive spans on a single input and merge them before substitution. Preserve all fork-specific patterns. Check synthetic overlaps, repeated redaction and long ordinary text. Keep unrelated diagnostic context readable.\
  **Candidate** — [`shared/redact.ts`](shared/redact.ts)\
  **Checks** — [`shared/redact-linear.test.ts`](shared/redact-linear.test.ts) · [`server/redact.test.ts`](server/redact.test.ts)\
  **Upstream** — [`9ace9377e`](https://github.com/milind-soni/OpenMausBot/commit/9ace9377e3c0bac7a1259c6aed62beab4720c1b4)

- **ID 181 · Mask sensitive diagnostics before shortening them** — Fix · A · High priority\
  Apply the shared redactor to the available error text before taking the short display tail on Codex exit. Check the earlier buffer boundary as well as the final slice. Preserve restart and error classification. Do not log raw data.\
  **Candidate** — [`server/drivers/codex.ts`](server/drivers/codex.ts)\
  **Inspect** — [`shared/redact.ts`](shared/redact.ts)\
  **Checks** — [`server/drivers/codex.test.ts`](server/drivers/codex.test.ts) · [`server/redact.test.ts`](server/redact.test.ts)\
  **Upstream** — [`d93d6feb5`](https://github.com/milind-soni/OpenMausBot/commit/d93d6feb5c17ecac257c1d82bd920ee395b3d136)

### 14.7 Credential changes on hold

- **ID 26 · OAuth editor assumptions** — Hold\
  Retain the current client-ID requirement. The upstream scopes-only editor guard assumes a different draft model. Hold the standalone patch. No changes to how a user stores credentials.\
  **Inspect** — [`src/components/mcp-draft.ts`](src/components/mcp-draft.ts) · [`src/components/McpServersPanel.tsx`](src/components/McpServersPanel.tsx)\
  **Checks** — [`src/components/McpServersPanel.test.ts`](src/components/McpServersPanel.test.ts)\
  **Upstream** — [`77c60ec6e`](https://github.com/milind-soni/OpenMausBot/commit/77c60ec6ef0362f2b8bd8fcec9e12ebd9ec87581)

- **ID 187 · Legacy team key confirmation flow** — Hold\
  Leave the legacy team key flow excluded. Do not add a new hosted account route to consume this change. No endpoint or account migration. Any retained local connection must stay bound to its intended user.\
  **Inspect** — [`server/routes/team-connections.ts`](server/routes/team-connections.ts)\
  **Checks** — [`server/routes/team-connections.test.ts`](server/routes/team-connections.test.ts)\
  **Upstream** — [`005286640`](https://github.com/milind-soni/OpenMausBot/commit/00528664056503a7f1f2511eb3090a3a67b5dbac)

## 15. Usage and cost management

Keep the current local ledger, per-turn attribution, monthly caps and opt-in provider reporting. Use the selected instance and observed model only with matching evidence. Preserve unknowns versus zero, cache reads versus writes, foreground versus background calls, and independent child usage. Never count nested totals twice or infer a price from an unpriced token count.

### 15.1 Local limits and pause controls

- **ID 98 · Optional additional budget controls** — Hold\
  Keep current monthly budget behavior. The earlier pre-baseline 344b33cd4 introduces a separate daily and per-bot cap system. Defer new limits and pause controls. The 36-file change affects settings, unattended runs and admission policy. Do not introduce a second enforcement or hosted billing path.\
  **Inspect** — [`server/spend.ts`](server/spend.ts) · [`server/config.ts`](server/config.ts) · [`src/components/UsageBudget.tsx`](src/components/UsageBudget.tsx)\
  **Checks** — [`server/spend.test.ts`](server/spend.test.ts) · [`src/components/UsageBudget.test.ts`](src/components/UsageBudget.test.ts)\
  **Upstream** — [`344b33cd4`](https://github.com/milind-soni/OpenMausBot/commit/344b33cd4a880f24b13e943c5804dec26429ab0e)

### 15.2 Model attribution and cached input

- **ID 101 · Match usage to the reported model** — Check\
  Check for an OpenCode-only discrepancy between the selected and actually reported model. If confirmed, attribute only matching instance and turn IDs at settlement. Keep explicit routing and missing-model fallback. The fork lacks upstream billing helpers. Do not rewrite past rows or add vendor billing.\
  **Inspect** — [`server/index.ts`](server/index.ts) · [`server/usage-ledger.ts`](server/usage-ledger.ts) · [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts)\
  **Checks** — [`server/usage-ledger.test.ts`](server/usage-ledger.test.ts) · [`server/usage-attribution.e2e.test.ts`](server/usage-attribution.e2e.test.ts) · [`server/group-thread-usage.test.ts`](server/group-thread-usage.test.ts)\
  **Upstream** — [`16a3f0b82`](https://github.com/milind-soni/OpenMausBot/commit/16a3f0b821a04c56cca09a87c7dea2dafd043d5d)

- **ID 153 · Include cached input in background ACP usage** — Fix · C\
  Carry existing foreground cache accounting into background ACP calls. Use the existing cachedInput ledger field. Distinguish providers that include cached input in their totals from those that report it separately. Preserve absent values and zeroes. Test 100 plus 20 cached and 120 including 20 cached, both totaling 120. Keep reasoning and cache-write counts separate.\
  **Candidate** — [`server/drivers/acp/background-text.ts`](server/drivers/acp/background-text.ts)\
  **Inspect** — [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts) · [`server/side-jobs.ts`](server/side-jobs.ts)\
  **Checks** — [`server/drivers/acp/background-text.test.ts`](server/drivers/acp/background-text.test.ts) · [`server/drivers/acp/acp.test.ts`](server/drivers/acp/acp.test.ts) · [`server/side-jobs.test.ts`](server/side-jobs.test.ts)\
  **Upstream** — [`77306920d`](https://github.com/milind-soni/OpenMausBot/commit/77306920d2adba22579502a57a1e99d4e5fa722c)

## 16. Data, tables and charts

All three findings are selected. Use the existing Data tools, sheet store, chart renderer and Markdown table. Preserve SQL restrictions, limits, cancellation, the last good preview, active history selection, inline receipts, the SQL dock, export behavior and keyboard controls. No new database engine, chart dependency, data source, top-level tool or desktop redesign.

**Integration proof.** Use the [isolated Data recipe](docs/verification/data.md). Run `node --experimental-strip-types scripts/verify-data.ts --check` with disposable data, then the focused [real Data flow](server/data/data.e2e.test.ts). Check 100,000 rows, history and paging, sorting, search, CSV and chart exports, a canceled query, two simultaneous imports, restart, chart/table switching and the original in-chat receipt. Exercise the Markdown table separately in chat because the Data fixture alone cannot verify its accessible name.

### 16.1 Concurrent imports and query results

- **ID 23 · Avoid database alias and saved result collisions** — Fix · A\
  In loadData replace the time-only attachment alias with a distinct internal identifier for each read-only connection using the available randomUUID. Keep DETACH in the matching finally block. In runSql check the normalized explicit result name before materialisation against saved card results and a running first result reserved by card ID. Freeze the clock and interleave two attachments. Fail one before its sibling reads. Verify independent tables and cleanup. A conflicting named query must leave the card readable, and unrelated named queries, unnamed results, refresh and cancellation must still work.\
  **Candidate** — [`server/data/tools.ts`](server/data/tools.ts)\
  **Inspect** — [`server/data/sheet.ts`](server/data/sheet.ts) · [`server/data/engine.ts`](server/data/engine.ts)\
  **Checks** — [`server/data/tools.test.ts`](server/data/tools.test.ts) · [`server/data/rpc.test.ts`](server/data/rpc.test.ts) · [`server/data/sheet.test.ts`](server/data/sheet.test.ts) · [`server/data/data.e2e.test.ts`](server/data/data.e2e.test.ts)\
  **Upstream** — [`33902d956`](https://github.com/milind-soni/OpenMausBot/commit/33902d95633947b2a342cb537ea7280f6352f674) · [`7eb96f177`](https://github.com/milind-soni/OpenMausBot/commit/7eb96f177e240054cd9bc701f98495f911c0acea)

### 16.2 Chart rendering safeguards

- **ID 180 · Keep chart display settings under application control** — Fix · A · High priority\
  Extend the recursive spec check to refuse usermeta.embedOptions before validation and compilation, including nested layers and concatenations. Trace loading older cards into DataChart. If older data bypasses this validation, prevent overrides at the embed boundary without rewriting saved cards. Keep the application’s actions, AST interpreter and theme in control. Reject nested and top-level overrides. Accept harmless metadata and valid layered charts. Verify stored cards on restart, inline and full views, SQL-only data binding and separate SVG and PNG export. Never allow arbitrary URLs or inline datasets.\
  **Candidate** — [`server/data/vega-lite-validator.ts`](server/data/vega-lite-validator.ts) · [`src/components/data/DataChart.tsx`](src/components/data/DataChart.tsx)\
  **Inspect** — [`src/components/data/InlineDataChart.tsx`](src/components/data/InlineDataChart.tsx) · [`server/data/render.ts`](server/data/render.ts) · [`server/data/tools.ts`](server/data/tools.ts)\
  **Checks** — [`server/data/vega-lite-validator.test.ts`](server/data/vega-lite-validator.test.ts) · [`src/components/data/DataChart.test.ts`](src/components/data/DataChart.test.ts) · [`server/data/render.test.ts`](server/data/render.test.ts) · [`server/data/data.e2e.test.ts`](server/data/data.e2e.test.ts)\
  **Upstream** — [`2c77d2ac5`](https://github.com/milind-soni/OpenMausBot/commit/2c77d2ac59d5f446b3ad0d74b8265f37f58a9737)

### 16.3 Accessible tables

- **ID 163 · Accessible Markdown table names** — Add · D\
  Derive a short plain-text accessible label from the first sanitized column heading. Collapse whitespace, bound by Unicode code points and fall back to the localized default for a blank heading. Pass a dedicated optional accessibility label to the existing table region. Keep the current visible title and download name. The existing RichTable name also determines CSV filenames and the expanded dialog title. Do not repurpose it globally. Test blank, repeated, long, Unicode and right-to-left headers, including the expanded table. Check sorting, focus, copy and unchanged CSV names.\
  **Candidate** — [`src/components/MarkdownTable.tsx`](src/components/MarkdownTable.tsx) · [`src/components/RichTable.tsx`](src/components/RichTable.tsx)\
  **Checks** — [`src/components/RichTable.test.ts`](src/components/RichTable.test.ts) · [`src/components/RichTable.fit.test.ts`](src/components/RichTable.fit.test.ts)\
  **Upstream** — [`3ab5780d0`](https://github.com/milind-soni/OpenMausBot/commit/3ab5780d071359107c55059ca65a361ab351b185)

## 17. Storage, backups and checkpoints

Only 182 and 191 qualify for a compatibility trial. Local per-turn checkpoints in [checkpoints.ts](server/checkpoints.ts) support the [turn digest](server/index.ts#L5533). The fork’s capture and diff paths do not imply a general restore feature. Preserve the existing three-second digest wait, refusal rules, exclusions, active pins and cancellation. Do not import upstream’s restore UI, retention system, second scheduler or shared VPS mechanisms.

**Storage proof.** Use independent disposable working folders and shadow stores. Compare stored blob bytes with a synthetic file before changing it, then verify its reported diff. Check that an untouched file stays untouched in the digest. Validate a legacy shadow, a failed capture, a failed cleanup and a restart with a live pin. Compare the test project’s own Git index, config, refs and contents before and after. For adjacent backup work use [the two-workspace fixture](docs/verification/workspace-backups.md) with encrypted exports, explicit confirmation, destination credentials preserved and an intact safety copy.

### 17.1 Conversation storage and registry writes

- **ID 61 · Conversation storage** — Hold\
  Keep the existing JSON registry, message database and backup contract. The upstream change reads a different generation of materialized registry files. Defer any storage migration. A mixed snapshot could pair the wrong bot registry with messages. Check restoration in a disposable copy, including interruption, before even considering a layout change.\
  **Inspect** — [`server/registry-store.ts`](server/registry-store.ts) · [`server/message-db.ts`](server/message-db.ts) · [`server/workspace-backup.ts`](server/workspace-backup.ts)\
  **Checks** — [`server/registry-store.test.ts`](server/registry-store.test.ts) · [`server/message-db.test.ts`](server/message-db.test.ts) · [`server/workspace-backup.test.ts`](server/workspace-backup.test.ts)\
  **Upstream** — [`c4ec7ec5c`](https://github.com/milind-soni/OpenMausBot/commit/c4ec7ec5c627a6bcad76aea50d5f6a25bf5a566a)

- **ID 137 · Registry write path** — Keep\
  Retain the current RegistryStore interface and JsonRegistry, including targeted thread saves and full-save fallback. The fork already separates writes and durability levels. Preserve ordering and rollback under write failures. No duplicate layer.\
  **Inspect** — [`server/registry-store.ts`](server/registry-store.ts) · [`server/store.ts`](server/store.ts)\
  **Checks** — [`server/registry-store.test.ts`](server/registry-store.test.ts) · [`server/registry-store-narrow.test.ts`](server/registry-store-narrow.test.ts)\
  **Upstream** — [`92cedf056`](https://github.com/milind-soni/OpenMausBot/commit/92cedf056588e31c47260a520adf0e69fe8d8c13)

### 17.2 Backup and restore integrity

- **ID 75 · Possible exclusions from workspace backups** — Hold\
  Keep existing backup contents. The cited patch omits Python environments and caches, which changes what a restore returns. Consider a size report first if export cost is material. A directory name does not prove the contents are reproducible. Check warnings, links and the restored file manifest before any future exclusions.\
  **Inspect** — [`server/workspace-backup.ts`](server/workspace-backup.ts) · [`server/workspace-backup-policy.ts`](server/workspace-backup-policy.ts)\
  **Checks** — [`server/workspace-backup.test.ts`](server/workspace-backup.test.ts) · [`server/workspace-backup-policy.test.ts`](server/workspace-backup-policy.test.ts)\
  **Upstream** — [`cbb2b7d58`](https://github.com/milind-soni/OpenMausBot/commit/cbb2b7d58581889088e6b2191e1b7efb081f2522)

- **ID 125 · Database snapshot coverage** — Keep\
  Keep existing SQLite snapshots for messages.db, runtime.db and bursts.db. Preserve the intentional exclusion of live DuckDB files and their write-ahead logs. Do not expand archive coverage, change the format or introduce a database migration. Never copy live database and log files independently. Test busy writers, interruption, absent sources, older backups and credential exclusions. Keep dictation and hosted moves out.\
  **Inspect** — [`server/workspace-backup-databases.ts`](server/workspace-backup-databases.ts) · [`server/workspace-backup-policy.ts`](server/workspace-backup-policy.ts) · [`server/workspace-backup.ts`](server/workspace-backup.ts) · [`server/data/engine.ts`](server/data/engine.ts)\
  **Checks** — [`server/workspace-backup-databases.test.ts`](server/workspace-backup-databases.test.ts) · [`server/workspace-backup-policy.test.ts`](server/workspace-backup-policy.test.ts) · [`server/workspace-backup.test.ts`](server/workspace-backup.test.ts) · [`server/workspace-backup-workflow.test.ts`](server/workspace-backup-workflow.test.ts)\
  **Upstream** — [`e76762171`](https://github.com/milind-soni/OpenMausBot/commit/e767621714409c6871725828bc8df379d3a6dc40)

### 17.3 Checkpoint accuracy and cleanup

- **ID 121 · Storage and checkpoints** — Hold\
  Retain checkpoint admission, pins and existing memory limits. Use findings 182 and 191 for precise changes. No single patch defines this combined topic. Automatic capture changes disk use and the set of files retained. Measure size and restore behavior in a disposable directory before proposing changes.\
  **Inspect** — [`server/checkpoints.ts`](server/checkpoints.ts) · [`server/engine-memory.ts`](server/engine-memory.ts)\
  **Checks** — [`server/checkpoints.test.ts`](server/checkpoints.test.ts) · [`server/checkpoints-perf.test.ts`](server/checkpoints-perf.test.ts) · [`server/engine-memory.test.ts`](server/engine-memory.test.ts)\
  **Upstream** — Topic only, no reliable single patch

- **ID 182 · Preserve the exact bytes in new local checkpoints** — Conditional · F\
  First demonstrate conversion by a working-tree attribute despite autocrlf being disabled. If confirmed, neutralize only the relevant Git conversions for new private shadows via their own info/attributes. Check the marker and index behavior in the upstream follow-up. Preserve earlier snapshots and avoid applying a new interpretation to old bytes. Compare LF, CRLF, a binary fixture with an eligible extension, encoding attributes and literal identifiers. Keep paths, exclusions, digests, cancellation and pins stable. Never edit the project’s attributes or global configuration. If legacy isolation cannot be proved, defer the port.\
  **Candidate** — [`server/checkpoints.ts`](server/checkpoints.ts)\
  **Inspect** — [`server/index.ts`](server/index.ts) · [`server/shared-vps-checkpoints.ts`](server/shared-vps-checkpoints.ts)\
  **Checks** — [`server/checkpoints.test.ts`](server/checkpoints.test.ts) · [`server/checkpoints-perf.test.ts`](server/checkpoints-perf.test.ts)\
  **Upstream** — [`c65bcbf1c`](https://github.com/milind-soni/OpenMausBot/commit/c65bcbf1cb9e3fd05529353558f85514aaee0862) · [`7cd83878a`](https://github.com/milind-soni/OpenMausBot/commit/7cd83878aa885b1ad12dcfe324a058fb1100880a)

- **ID 191 · Remember failed checkpoint cleanup across restarts** — Conditional · F\
  Show that a failed collection is forgotten after restart. If confirmed, store a small, atomic pending marker inside the affected private shadow only. Recheck identity and active pins, serialize with existing work, and retry at a safe existing maintenance opportunity. Remove the marker only after successful cleanup. Simulate a crash before and after collection, another failure, a concurrent capture and a protected diff. An earlier process may still be collecting. Skip when exclusivity is uncertain. No aggressive pruning, new timer, per-turn retry or change to shared VPS maintenance.\
  **Candidate** — [`server/checkpoints.ts`](server/checkpoints.ts)\
  **Inspect** — [`server/index.ts`](server/index.ts) · [`server/shared-vps-checkpoints.ts`](server/shared-vps-checkpoints.ts)\
  **Checks** — [`server/checkpoints.test.ts`](server/checkpoints.test.ts) · [`server/checkpoints-perf.test.ts`](server/checkpoints-perf.test.ts) · [`server/shared-vps-seat.test.ts`](server/shared-vps-seat.test.ts)\
  **Upstream** — [`7bd02edc1`](https://github.com/milind-soni/OpenMausBot/commit/7bd02edc1af8adb9c97866ea4e01c5bc76524243)

## 18. Desktop interface and accessibility

The owner declined this category. These seven entries document the boundary. Exclude title-bar changes, shortcuts, greeting rules, global input changes, reconnect policies, workspace caching, tray work and warning suppression. Existing controls required by other explicitly selected features remain available. No changes to this category’s tests or production behavior are proposed.

### 18.1 Text input and localization

- **ID 45 · Usability fixes** — Declined\
  Keep existing composition handling. The referenced upstream VPS and Ollama panels are absent here. The general keyboard tests are a baseline. Require an actual field-level fixture where Enter commits characters without starting a connection. Leave computer settings untouched.\
  **Inspect** — [`src/components/VpsComputersCard.tsx`](src/components/VpsComputersCard.tsx) · [`src/lib/send-key.ts`](src/lib/send-key.ts)\
  **Checks** — [`src/lib/send-key.test.ts`](src/lib/send-key.test.ts) · [`src/components/Composer.ime.test.ts`](src/components/Composer.ime.test.ts)\
  **Upstream** — [`3faa268dc`](https://github.com/milind-soni/OpenMausBot/commit/3faa268dc02abb7004fa9dfc151eb53a1600d3c1)

- **ID 190 · Names with combining accents in greetings** — Declined\
  Leave the existing greeting logic untouched, including the handling of combining accents. Compare composed and decomposed accents with apostrophes, blank input, other scripts and one-word names. Limit the change to display.\
  **Inspect** — [`shared/greeting-name.ts`](shared/greeting-name.ts) · [`server/initial-greeting.ts`](server/initial-greeting.ts) · [`src/components/SimpleHelperIntro.tsx`](src/components/SimpleHelperIntro.tsx)\
  **Checks** — [`server/initial-greeting.test.ts`](server/initial-greeting.test.ts)\
  **Upstream** — [`829e571c1`](https://github.com/milind-soni/OpenMausBot/commit/829e571c1c0a7f034cff172eb6df1835afaa6358)

### 18.2 Workspace switching and reconnects

- **ID 60 · Workspace switcher and bot model settings** — Declined\
  Retain the current workspace switcher and per-bot model selection. The release reference does not justify replacing the title bar or changing model defaults. Check keyboard and pointer selection across two workspaces. Retain the existing drag area, drafts and pending work.\
  **Inspect** — [`src/components/DesktopWorkspaceSwitcher.tsx`](src/components/DesktopWorkspaceSwitcher.tsx) · [`src/state/snapshot-navigation.ts`](src/state/snapshot-navigation.ts)\
  **Checks** — [`src/components/DesktopWorkspaceSwitcher.test.ts`](src/components/DesktopWorkspaceSwitcher.test.ts) · [`src/components/DesktopWorkspaceSwitcher.home.test.ts`](src/components/DesktopWorkspaceSwitcher.home.test.ts)\
  **Upstream** — [`36c247791`](https://github.com/milind-soni/OpenMausBot/commit/36c2477914f510a34b8e35886147338196926c4f)

- **ID 165 · Reconnect policy while the desktop window is hidden** — Declined\
  Keep current visibility, sleep and reconnect policy. Do not import a background timer or a preload bridge change. Hold a background reconnect policy until power use, offline behavior, logout and repeated hide/show transitions are measured. Never wake an intentionally sleeping server.\
  **Inspect** — [`src/lib/live-events.ts`](src/lib/live-events.ts) · [`electron/main.mjs`](electron/main.mjs) · [`electron/preload.cjs`](electron/preload.cjs)\
  **Checks** — [`src/lib/live-events.test.ts`](src/lib/live-events.test.ts)\
  **Upstream** — [`7b44f8c1b`](https://github.com/milind-soni/OpenMausBot/commit/7b44f8c1ba5ac7fe9a37879a021030ec79596595)

- **ID 189 · Keep desktop workspace snapshots isolated** — Declined\
  Keep current workspace switching, snapshot reconciliation and live-event handling. No new snapshot cache or switching logic. Preserve current live replay, queues, scroll position and unread state. Avoid a new cache or persisting private snapshots. Check revocation and two windows.\
  **Inspect** — [`src/state/store.tsx`](src/state/store.tsx) · [`src/state/snapshot-navigation.ts`](src/state/snapshot-navigation.ts) · [`src/components/DesktopWorkspaceSwitcher.tsx`](src/components/DesktopWorkspaceSwitcher.tsx)\
  **Checks** — [`src/state/store.test.ts`](src/state/store.test.ts) · [`src/state/snapshot-navigation.test.ts`](src/state/snapshot-navigation.test.ts) · [`src/components/DesktopWorkspaceSwitcher.test.ts`](src/components/DesktopWorkspaceSwitcher.test.ts) · [`src/lib/usage-snapshot.test.ts`](src/lib/usage-snapshot.test.ts)\
  **Upstream** — [`b37327fe6`](https://github.com/milind-soni/OpenMausBot/commit/b37327fe691c40f89f0b2edc001841ea0b965baa)

### 18.3 Native desktop behavior

- **ID 62 · Desktop and permission fixes** — Declined\
  Leave desktop warning, tray, startup and repeated-permission handling unchanged. Test two different requests with the same generic label and a genuine repeated request. Global warning suppression could hide a real loop. No tray or startup change.\
  **Inspect** — [`server/host/loop-guard.ts`](server/host/loop-guard.ts)\
  **Checks** — [`server/host/loop-guard.test.ts`](server/host/loop-guard.test.ts) · [`server/loop-guard.e2e.test.ts`](server/loop-guard.e2e.test.ts)\
  **Upstream** — [`7450bcd8f`](https://github.com/milind-soni/OpenMausBot/commit/7450bcd8f26034b815ccdcbc4daac3da4d79ed1f)

- **ID 82 · Windows display scaling overlaps finding 33** — Declined\
  The cited Windows sizing patch also appears at item 33. No desktop or scaling change is selected. Compare scaled and whole-number displays. Do not import a second rounding step or change input routing.\
  **Inspect** — [`server/browser/chrome/wrapper.ts`](server/browser/chrome/wrapper.ts)\
  **Checks** — [`server/browser/chrome/wrapper.test.ts`](server/browser/chrome/wrapper.test.ts)\
  **Upstream** — [`7a501740e`](https://github.com/milind-soni/OpenMausBot/commit/7a501740e198eaffc319a308381c81ca06152cc7)

## 19. Performance, reliability and recovery

**Default outcome is no production change.** The current performance and reliability setup is working well. A speed claim or a matching upstream file is insufficient. Reject anything that overlaps existing rendering, memory relief, retry, provider compaction, scheduling, activity matching, process management, browser recovery or connection handling. One possible missing boundary warrants a read-only investigation under 19.2.

**Admission test.** Identify the active caller and a missing guarantee. Reproduce the failure using synthetic data after approval. Compare identical inputs, output bytes and ordering, current timeouts, cancellation, memory use and latency over repeated runs under the same conditions. A candidate must be additive, localized, reversible and demonstrably independent of existing mechanisms. If any of those conditions fail or the evidence is noisy, leave the code alone. Do not install monitoring, add telemetry, create caches or change defaults.

### 19.1 Startup and long conversations

- **ID 64 · Packaging and long-history claims** — Hold\
  The reference adds provider SDK packaging dependencies. It establishes no separate performance fix. Leave packaging and startup intact. Do not add unneeded SDKs or change release packaging. Verify the isolated installed package in addition to CLI source tests before proposing any correction.\
  **Inspect** — [`scripts/build-npm-package.mjs`](scripts/build-npm-package.mjs) · [`scripts/bundle-server.mjs`](scripts/bundle-server.mjs)\
  **Checks** — [`server/headless-cli.e2e.test.ts`](server/headless-cli.e2e.test.ts)\
  **Upstream** — [`bd0215655`](https://github.com/milind-soni/OpenMausBot/commit/bd02156557005e635656f2661b489a669fff9423)

- **ID 68 · Idle and rendering performance** — Keep\
  Keep current component loading, render scheduling and store subscriptions. The upstream bundle overlaps active implementations. Do not replace selectors, add a cache or refactor the store. The source touches many surfaces. Preserve initial load, live events, drafts, attachment limits, accessibility and optional widgets. No bundle-wide port.\
  **Inspect** — [`src/state/store.tsx`](src/state/store.tsx) · [`src/components/ChatView.tsx`](src/components/ChatView.tsx) · [`server/attachments.ts`](server/attachments.ts)\
  **Checks** — [`src/state/store.test.ts`](src/state/store.test.ts) · [`src/components/ChatView.rows.test.ts`](src/components/ChatView.rows.test.ts) · [`server/attachments.test.ts`](server/attachments.test.ts)\
  **Upstream** — [`fed50f025`](https://github.com/milind-soni/OpenMausBot/commit/fed50f025433807e1c2cfef5c297cd4c3ac45ce6)

- **ID 90 · Long conversation context and provider compaction** — Hold\
  Keep current context and provider continuity. The representative change hands compaction to engines and writes summaries. Bound the narrower replay issue under finding 20. Compare a resumed long conversation, tool history and usage accounting. Broad adoption could drop context or duplicate a completed action. No warm-session or model change.\
  **Inspect** — [`server/delta-context.ts`](server/delta-context.ts) · [`server/drivers/claude.ts`](server/drivers/claude.ts) · [`server/drivers/codex.ts`](server/drivers/codex.ts)\
  **Checks** — [`server/delta-context.test.ts`](server/delta-context.test.ts) · [`server/context-compaction.e2e.test.ts`](server/context-compaction.e2e.test.ts) · [`server/drivers/codex.test.ts`](server/drivers/codex.test.ts)\
  **Upstream** — [`198b84350`](https://github.com/milind-soni/OpenMausBot/commit/198b84350b69eadc759bf0ab906747363318d4fa)

### 19.2 Bounded responses and multilingual streams

- **ID 41 · Limit control response size and release abandoned streams** — Check\
  Inspect whether a byte limit is already imposed end to end before control-state JSON is decoded. Only investigate if this leaves an independent, unbounded response path. Use the upstream 64 KiB limit as a fixture boundary, never a new global setting. Compare valid responses, chunked responses without lengths, oversized bodies, cancellation, unauthorized status and timeout. Preserve the blocked state on uncertainty. Do not change the client, cache, thresholds or policies without proof of a distinct missing protection.\
  **Inspect** — [`server/control-client.ts`](server/control-client.ts)\
  **Checks** — [`server/control-client.test.ts`](server/control-client.test.ts)\
  **Upstream** — [`aef8d4f9d`](https://github.com/milind-soni/OpenMausBot/commit/aef8d4f9d361b582081c1f6ffa19c5f6dab16636)

- **ID 170 · UTF-8 delivery for chat and browser streams** — Keep\
  Keep current browser and server stream writers and their slow-client behavior. The cited change overlaps existing transport. Only the separate Companion proxy case in 171 is planned. Use long Hindi and emoji events, then a heartbeat and a small reply. Verify byte-for-byte order, disconnect cleanup and that one slow viewer cannot delay others. No new proxy.\
  **Inspect** — [`server/browser-live.ts`](server/browser-live.ts) · [`server/browser/viewers/live-v1.ts`](server/browser/viewers/live-v1.ts) · [`server/sse-fanout.ts`](server/sse-fanout.ts)\
  **Checks** — [`server/browser-live.test.ts`](server/browser-live.test.ts) · [`server/browser/viewers/live-v1.test.ts`](server/browser/viewers/live-v1.test.ts) · [`server/sse-fanout.test.ts`](server/sse-fanout.test.ts)\
  **Upstream** — [`c5b1644c8`](https://github.com/milind-soni/OpenMausBot/commit/c5b1644c89bbcc1e638ad20944cb57dd2f9d1bc2)

### 19.3 Progress and activity history

- **ID 168 · Only query relevant assignments for progress updates** — Keep\
  Retain assignment reads and progress dispatch. A thread-only query changes the current filtering path. Do not add a second lookup, SQL hint or index for an unmeasured benefit. Compare identical progress events across many threads, multiple assignments in one thread and terminated work. Measure rows read and query plan before accepting extra complexity.\
  **Inspect** — [`server/runtime-coordinator.ts`](server/runtime-coordinator.ts) · [`server/runtime/store.ts`](server/runtime/store.ts)\
  **Checks** — [`server/runtime-coordinator.test.ts`](server/runtime-coordinator.test.ts) · [`server/runtime/store.test.ts`](server/runtime/store.test.ts)\
  **Upstream** — [`9f2a14628`](https://github.com/milind-soni/OpenMausBot/commit/9f2a146285e529babef1afdeaf471fd3af002fcf)

- **ID 169 · Match approvals within the same thread and tool** — Keep\
  Retain current Activity matching. A new grouping index would overlap existing matching and could change nearest-time or tie behavior. Compare every output row for equal timestamps, unmatched denials, missing IDs and repeated tools across threads. Benchmark at the existing scan limit.\
  **Inspect** — [`server/activity.ts`](server/activity.ts)\
  **Checks** — [`server/activity.test.ts`](server/activity.test.ts)\
  **Upstream** — [`6931848d2`](https://github.com/milind-soni/OpenMausBot/commit/6931848d23eeed6877c305993a9e19a67ac7b60c)

### 19.4 Memory pressure and crash recovery

- **ID 135 · Existing low-memory browser reclamation** — Keep\
  Keep current idle-engine and unused-browser reclamation, cooldowns and sustained-pressure behavior. The retained code already prioritizes unused browsers over active turns. Use synthetic pressure, shared sessions and active viewers to guard ownership. Avoid tightening thresholds or terminating a live turn earlier.\
  **Inspect** — [`server/engine-memory.ts`](server/engine-memory.ts) · [`server/host/browser-reclaim.ts`](server/host/browser-reclaim.ts)\
  **Checks** — [`server/engine-memory.test.ts`](server/engine-memory.test.ts) · [`server/host/browser-reclaim.test.ts`](server/host/browser-reclaim.test.ts) · [`server/browser-lifecycle-cleanup.test.ts`](server/browser-lifecycle-cleanup.test.ts)\
  **Upstream** — [`1c3d3fe01`](https://github.com/milind-soni/OpenMausBot/commit/1c3d3fe012e1eeb50e4f4c18ba17acafabdd1781)

- **ID 139 · Existing recovery and save behavior** — Keep\
  Keep current capacity checks, idle handling and batched saves. No standalone patch supports this grouped recovery topic. Address individual reproducible failures under their own records. Check a restart with active work and pending saves. Do not add a second scheduler, crash loop or automatic retry of uncertain actions.\
  **Inspect** — [`server/engine-memory.ts`](server/engine-memory.ts) · [`server/runtime-coordinator.ts`](server/runtime-coordinator.ts) · [`server/registry-store.ts`](server/registry-store.ts)\
  **Checks** — [`server/engine-memory.test.ts`](server/engine-memory.test.ts) · [`server/runtime-coordinator.test.ts`](server/runtime-coordinator.test.ts) · [`server/registry-store-narrow.test.ts`](server/registry-store-narrow.test.ts)\
  **Upstream** — Topic only, no reliable single patch

## 20. Self-hosting, installation and platform support

**Default outcome is no production change.** Existing diagnostics are adequate. Preserve the Windows app, Linux server and desktop-only roles, command names, exit codes, current output, install flows, permissions, SSH aliases, startup and update behavior. No new automatic repair, background health service or action triggered by a diagnostic. Leave shared VPS automatic repair completely alone.

**Admission test.** Reproduce a distinct, currently undiagnosed failure with an injected probe. Show the existing report cannot distinguish it. Consider only a read-only, additive explanation using already available information. Test old consumers, redaction, no network expansion, zero mutations and no extra service starts. A proposal requiring new credentials, system writes, reconfiguration, repair or overlap with current checks is outside this plan.

### 20.1 Self-hosted setup and diagnostics

- **ID 112 · Self-hosted connection diagnostics** — Keep\
  Existing role-aware diagnostics cover this setup. Skip the desktop SSH installer, update tracking and remote provisioning. Existing setup and diagnostics stay unchanged. Connection diagnostics can separate server and desktop failures. Automatic provisioning introduces trust, permission and update risks. No deployment changes.\
  **Inspect** — [`server/headless/host-doctor.ts`](server/headless/host-doctor.ts) · [`server/update-check.ts`](server/update-check.ts) · [`deploy/install.sh`](deploy/install.sh)\
  **Checks** — [`server/headless/host-doctor.test.ts`](server/headless/host-doctor.test.ts) · [`server/update-check.test.ts`](server/update-check.test.ts) · [`scripts/testing/deploy-install.test.ts`](scripts/testing/deploy-install.test.ts)\
  **Upstream** — [`e2372c018`](https://github.com/milind-soni/OpenMausBot/commit/e2372c018d4e050386d059697dbfc860adc32e76)

- **ID 127 · Read-only server health checks** — Check\
  Check only whether an otherwise unreported failure can be described from existing read-only probe results. No current gap has been demonstrated. Preserve the existing diagnostics, machine-readable result and human remediation flow. No new probes, changes to exit status, automatic startup repair, restarts, deployment changes or live access. Simulate an unavailable dependency through the injected probe. Preserve all shared VPS repair logic.\
  **Inspect** — [`server/headless/commands.ts`](server/headless/commands.ts) · [`server/headless/host-doctor.ts`](server/headless/host-doctor.ts) · [`deploy/podman/setup.sh`](deploy/podman/setup.sh) · [`server/shared-vps-gateway.ts`](server/shared-vps-gateway.ts) · [`server/shared-vps-seat.ts`](server/shared-vps-seat.ts) · [`server/shared-vps-journal.ts`](server/shared-vps-journal.ts)\
  **Checks** — [`server/headless/host-doctor.test.ts`](server/headless/host-doctor.test.ts) · [`scripts/testing/deploy-install.test.ts`](scripts/testing/deploy-install.test.ts)\
  **Upstream** — [`29b8d3a79`](https://github.com/milind-soni/OpenMausBot/commit/29b8d3a79c8c7d9f821ad586ffb1eb13784ae5c2)

### 20.2 Windows installation and ownership

- **ID 136 · Existing Windows runtime extraction** — Keep\
  The Windows preparation script uses System32 tar and probes the staged driver version. Retain pins, provenance and existing archive verification. No duplicate download or runtime updater. Check signed inputs and Windows preparation only if a packaging change is separately authorized.\
  **Inspect** — [`scripts/prepare-cua-win.mjs`](scripts/prepare-cua-win.mjs) · [`scripts/cua-binary-version.mjs`](scripts/cua-binary-version.mjs)\
  **Checks** — [`scripts/cua-binary-version.test.mjs`](scripts/cua-binary-version.test.mjs) · [`scripts/cua-windows-background.test.mjs`](scripts/cua-windows-background.test.mjs)\
  **Upstream** — [`0af84856e`](https://github.com/milind-soni/OpenMausBot/commit/0af84856e0c7945635853886fa4f035677319e3b)

- **ID 138 · Existing data-directory ownership checks** — Keep\
  Electron and server share Windows process identity and live-owner checks. Preserve conservative lease refusal and reboot recovery. An inaccessible live process is not proof of a stale lock. Keep tests for PID reuse, process exit and unconfirmed identity.\
  **Inspect** — [`electron/data-dir-lease.mjs`](electron/data-dir-lease.mjs) · [`server/data-dir-lease.ts`](server/data-dir-lease.ts)\
  **Checks** — [`electron/data-dir-lease-windows.node-test.mjs`](electron/data-dir-lease-windows.node-test.mjs) · [`electron/data-dir-lease.node-test.mjs`](electron/data-dir-lease.node-test.mjs) · [`server/data-dir-lease.test.ts`](server/data-dir-lease.test.ts)\
  **Upstream** — [`c18fe85e5`](https://github.com/milind-soni/OpenMausBot/commit/c18fe85e5599b0c9cb714fe201f9339b7aa13797)

### 20.3 Computer defaults and tool startup

- **ID 130 · Windows tool discovery and default settings** — Hold\
  Keep current Windows tool discovery and defaults. The older references concern tool caching and a temporary substitute. Both overlap current setup and may expose stale tools. The prior group lacks a unique in-window patch. Cached tools can become stale and change authorization or startup timing. Keep computer defaults, capability limits and current discovery unchanged.\
  **Inspect** — [`server/drivers/chat-mcp-tools.ts`](server/drivers/chat-mcp-tools.ts) · [`server/computer-tool-list.ts`](server/computer-tool-list.ts)\
  **Checks** — [`server/drivers/chat-mcp-tools.test.ts`](server/drivers/chat-mcp-tools.test.ts) · [`server/computer-tool-list.test.ts`](server/computer-tool-list.test.ts) · [`server/mcp-gate.test.ts`](server/mcp-gate.test.ts)\
  **Upstream** — [`8f845c95a`](https://github.com/milind-soni/OpenMausBot/commit/8f845c95ae7693c7c89fa304f7a8b8f59775b186) · [`efb96dcdc`](https://github.com/milind-soni/OpenMausBot/commit/efb96dcdc1f2f797de93e3db6c8dd906d81fbc11)

## 21. Tool discovery and agent runtime integration

The previous analysis proposed this category. The owner’s latest list stopped at 20. Keep all eight topics pending. Earlier permission and reliability fixes in categories 9 and 14 remain independently scoped. They cannot authorize changes to general discovery, session restart, provider prompts or response handling here.

### 21.1 Tool discovery and startup budgets

- **ID 111 · Claude runtime and tool search** — Pending\
  The source patch suppresses replies after Stop. Compare against existing stopRequested checks before proposing a display guard. Keep the broker, pending approvals and completion accounting. Existing tool deferral overlaps the wider feature proposal.\
  **Inspect** — [`server/drivers/claude.ts`](server/drivers/claude.ts) · [`server/drivers/claude-tool-search.ts`](server/drivers/claude-tool-search.ts)\
  **Checks** — [`server/drivers/claude.test.ts`](server/drivers/claude.test.ts) · [`server/drivers/claude-tool-search.test.ts`](server/drivers/claude-tool-search.test.ts) · [`server/claude-turn-failures.e2e.test.ts`](server/claude-turn-failures.e2e.test.ts)\
  **Upstream** — [`8b015a572`](https://github.com/milind-soni/OpenMausBot/commit/8b015a5728d8b268368fd469fa247c3e825ab0f1)

- **ID 119 · Tools and sign-in** — Pending\
  Leave tool count and byte budgets, Gemini sign-in, environment scoping and schema validation unchanged pending a category decision. Commit 68991787a contains conflict markers in agents-mcp-env.ts. Consult corrected upstream context. A raw patch could break registration and filtering.\
  **Inspect** — [`server/tool-schema-profile.ts`](server/tool-schema-profile.ts) · [`server/tool-list-budget.ts`](server/tool-list-budget.ts) · [`server/drivers/agents-mcp.ts`](server/drivers/agents-mcp.ts) · [`server/drivers/agents-mcp-env.ts`](server/drivers/agents-mcp-env.ts)\
  **Checks** — [`server/tool-schema-profile.test.ts`](server/tool-schema-profile.test.ts) · [`server/tool-list-budget.test.ts`](server/tool-list-budget.test.ts) · [`server/drivers/agents-mcp-env.test.ts`](server/drivers/agents-mcp-env.test.ts)\
  **Upstream** — [`68991787a`](https://github.com/milind-soni/OpenMausBot/commit/68991787ae2d2d5daafc7f47580fad3cd1d15b69)

- **ID 128 · Existing tool deferral and measured prompt size** — Pending\
  The fork already defers optional tools. Measure fresh and resumed prompt bytes on matching scopes before any additional change. Keep opt-outs, default tool visibility, count limits and the last complete directory. Avoid new discovery calls or unverified token savings.\
  **Inspect** — [`server/agents-bridge-switch.ts`](server/agents-bridge-switch.ts) · [`server/drivers/agents-claude-defer.ts`](server/drivers/agents-claude-defer.ts) · [`server/drivers/turn-mcp.ts`](server/drivers/turn-mcp.ts)\
  **Checks** — [`server/agents-bridge-switch.test.ts`](server/agents-bridge-switch.test.ts) · [`server/drivers/claude-tool-search.test.ts`](server/drivers/claude-tool-search.test.ts) · [`server/drivers/turn-mcp.test.ts`](server/drivers/turn-mcp.test.ts)\
  **Upstream** — [`b945b7b98`](https://github.com/milind-soni/OpenMausBot/commit/b945b7b98d8300b07230f89a6063b0ddd8fe44fe)

### 21.2 Custom MCP sign-in and session changes

- **ID 67 · Custom MCP authentication** — Pending\
  Check that editing a listed OAuth server retains private credentials and callback identity. Keep existing sign-in and refresh locks. The linked mcp-bot-rules module is absent here. Do not add new redirects, scopes-only flows or expose secret URL details.\
  **Inspect** — [`server/routes/mcp-servers.ts`](server/routes/mcp-servers.ts) · [`server/mcp-oauth.ts`](server/mcp-oauth.ts) · [`src/components/mcp-draft.ts`](src/components/mcp-draft.ts)\
  **Checks** — [`server/routes/mcp-servers.test.ts`](server/routes/mcp-servers.test.ts) · [`server/mcp-oauth.test.ts`](server/mcp-oauth.test.ts)\
  **Upstream** — [`6e49d75e7`](https://github.com/milind-soni/OpenMausBot/commit/6e49d75e7195083217675fd17c244db6aae4ba05)

- **ID 166 · Refresh custom ACP sessions when MCP configuration changes** — Pending\
  Keep existing session behavior. An upstream restart on changed registration would introduce a new lifecycle decision for custom ACP. Prevents stale tools but can restart a session. Verify unchanged registrations keep their process and outstanding work is never replayed.\
  **Inspect** — [`server/drivers/acp/custom.ts`](server/drivers/acp/custom.ts) · [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts)\
  **Checks** — [`server/drivers/acp/custom.test.ts`](server/drivers/acp/custom.test.ts) · [`server/drivers/acp/shared-process.test.ts`](server/drivers/acp/shared-process.test.ts) · [`server/drivers/acp/tool-scope.test.ts`](server/drivers/acp/tool-scope.test.ts)\
  **Upstream** — [`2ef080631`](https://github.com/milind-soni/OpenMausBot/commit/2ef0806314652a94d41b4c3943aadd9d8a8b98e8)

### 21.3 Tool results and completed responses

- **ID 13 · Command Code persona** — Pending\
  Leave Command Code prompt assembly intact. Any future comparison needs the final serialized request for both split and ordinary prompts. The upstream promptNote hook is absent. Split prompts already place system text inside the composed body. A standalone adapter patch would be incomplete.\
  **Inspect** — [`server/drivers/acp/command-code.ts`](server/drivers/acp/command-code.ts) · [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts) · [`server/drivers/prompt-split.ts`](server/drivers/prompt-split.ts)\
  **Checks** — [`server/drivers/acp/command-code.test.ts`](server/drivers/acp/command-code.test.ts) · [`server/drivers/prompt-split.test.ts`](server/drivers/prompt-split.test.ts)\
  **Upstream** — [`ab610d374`](https://github.com/milind-soni/OpenMausBot/commit/ab610d374f84a70ec0725070d377c7770fb8bcd7)

- **ID 24 · Malformed tool responses** — Pending\
  Keep current tool response handling pending an inventory of legitimate empty successes and an explicit decision on category 21. An invalid success currently becomes an empty object. Confirm every caller’s success contract so valid no-content responses remain usable.\
  **Inspect** — [`server/drivers/agents-client.ts`](server/drivers/agents-client.ts)\
  **Checks** — [`server/drivers/agents-proxy.test.ts`](server/drivers/agents-proxy.test.ts) · [`server/drivers/agents-bridge-wire.test.ts`](server/drivers/agents-bridge-wire.test.ts)\
  **Upstream** — [`cc7ee66a6`](https://github.com/milind-soni/OpenMausBot/commit/cc7ee66a610d4d1d6fd6baad1ff702711a4692c2)

- **ID 155 · Preserve completed ACP answers if local persistence fails** — Pending\
  The upstream change separates completed output from local receipt failures. Retain it for review only. No changes to recovery, history or response handling here. Deliver the completed answer once. Avoid swallowing a genuine provider rejection or repeating prior tool calls.\
  **Inspect** — [`server/drivers/acp/core.ts`](server/drivers/acp/core.ts) · [`server/drivers/prompt-split.ts`](server/drivers/prompt-split.ts)\
  **Checks** — [`server/drivers/prompt-split.test.ts`](server/drivers/prompt-split.test.ts) · [`server/acp-recovery.e2e.test.ts`](server/acp-recovery.e2e.test.ts) · [`server/drivers/acp/acp.test.ts`](server/drivers/acp/acp.test.ts)\
  **Upstream** — [`802ca7a99`](https://github.com/milind-soni/OpenMausBot/commit/802ca7a99f2b658dd2f1b7cc53d946a2a4eb6599)

## Completion record for future work

After each approved change, record the audit ID and upstream SHA, observed failure, unchanged baseline, adapted lines, altered files, regression evidence, skipped checks, independent review and rollback instructions. Close an item as already covered when the current fork passes the required behavior without a port. Keep declined, pending and held items out of implementation until the owner revises their scope.
