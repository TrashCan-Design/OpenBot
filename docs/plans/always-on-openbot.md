# Always-on OpenBot for one owner

**0.1.161 · Implementation in progress · 29 December 2026 · Local testing only**

Baseline [OpenBot release/0.1.160 at f899b317c](https://github.com/TrashCan-Design/OpenBot/commit/f899b317cd9ae69320ebb84fe3380afb09f11532). This document covers the two Ubuntu servers, two laptops, Android and the existing shared VPS. It supplements the [earlier integration plan](../../implementation_plan.md). Sections 1–13 describe the target behavior. See the [implementation checkpoint](#15-implementation-checkpoint-for-01161) for the current limits and the checks still needed before a move.

[Owner decisions](#recorded-decisions-and-assumptions) · [Placement](#3-where-work-runs) · [Approval timing](#approval-and-cancellation-timeline) · [AGY](#5-agy-delegation-and-authorized-external-actions) · [Migration](#6-moving-the-windows-workspace-without-duplicate-execution) · [Android](#android-acceptance-matrix) · [Setup](#8-windows-setup-bot-and-server-provisioning) · [Memory](#9-one-gigabyte-qualification) · [Release](#10-one-release-two-additional-linux-artifacts) · [Files](#11-files-and-delivery-order) · [Protection](#12-what-stays-protected) · [Verification](#13-verification-and-rollback) · [Baseline results](#14-what-has-been-verified)

## 1. What the owner should experience

Main (VM 1) holds the schedule and the shared history. At 00:30 India time it wakes a scheduled task even if the owner is asleep. **When the primary laptop is online, all task execution starts there.** This includes provider calls, scheduled work, follow-ups and instructions sent from Android or the second laptop. Windows can drive the existing shared VPS. A busy laptop queues the work. Neither VM takes over because a model, computer, file or login is unavailable.

**Only when the primary laptop is offline** may Main execute task steps or delegate to AGY on Second (VM 2). Multiple requested bots can collaborate. The server runs one step at a time across them. Main continues scheduling, storage, authorization, sync and health checks in both modes. The phone can see the conversation, answer an approval, stop a job or take back a computer. AGY answers appear as ordinary bot messages and attachments. Reopening Windows never starts a second scheduler.

| Location | Responsibility | Boundary |
| --- | --- | --- |
| Primary Windows laptop | Initial Setup Bot, existing workspace before migration, sole online executor after migration, Electron and web access | An open web page alone supplies no execution capability. Keep Windows concurrency and current permissions. |
| Main, VM 1 | Authoritative workspace, scheduler, receipts, permissions and sessions. Offline execution via Codex or other supported providers | Headless Ubuntu E2.1.Micro, 1 GB RAM, private Tailscale HTTPS, existing Wazuh agent only. No DuckDB, browser, GUI or local build. |
| Second, VM 2 | Private Rust service. Run the official Antigravity CLI only during laptop-offline execution, under Main's single reservation | Ubuntu E2.1.Micro, 1 GB RAM, Tailscale. No OpenBot server, Wazuh installation, browser stack or source build. |
| Existing shared VPS | Existing tool for browser, GUI, installations, builds, heavy Python and tests, controlled by the laptop online or Main offline | Preserve Docker desktop, browser profiles, access checks, SSH routing, control leases, auto-start and recovery. No separate scheduler. |
| Second laptop and Android | Independently paired sessions, history, controls, status and notifications | Reading the workspace does not grant execution on that device. |

### Recorded decisions and assumptions

| Questionnaire | Design commitment |
| --- | --- |
| 1–4B | Use existing Ubuntu micro VMs, 4 GiB disk swap total per VM plus zram, Windows saved SSH aliases supplied later, migrate existing Windows workspace and preserve a recovery path. |
| 5A, 7A/C | Serial execution across Main, Second and their VPS steps. Allow requested multi-bot workflows by saving the parent, running one child at a time and resuming the parent. Keep independent Windows work concurrent. |
| 6A, 8A | At 15 minutes allow eligible queued work. Notify about an unsuspendable CLI and accept a valid response through minute 20. If unanswered, stop and verify cleanup. Both timers are adjustable. Never retry unknown effects automatically. |
| 9B/C | Allow the specific external actions the owner actually requested, within existing grants and approval rules. Preserve repository and routine restrictions. |
| 10–12B | Transfer the full authorized task file set. All eligible bots and routines may delegate under the placement rule. The owner can disable AGY. Main can arrange completion of verified missing work on the current executor. |
| 13–14 | One hour of active execution, 24 hours in queue, short result retention, configurable by routine. Ordinary conversation replies. |
| 15B–17C | Explicitly linked owner devices share private notes and scheduled sends. Temporary side questions remain isolated. Full Android coverage including previous features, safe re-pairing and selected schedule transfer. |
| 18A–20A | Preserve Tailscale with minimal route changes. Assignment authorizes the reviewed scripts. Enforce laptop-only execution online. Use Main and Second only offline. The shared VPS remains available to the active executor. |
| 21A | Omit DuckDB from the initial Linux server package. Preserve Windows Data. Use authorized Python CSV and SQLite operations for compatible tasks. |
| 22A, 23 | Newest compatible verified pair for installation. Upgrades on request. Only create a user backup on request at the specified destination. No new automatic backup policy. |
| 24A–J | India Standard Time, typically four or five jobs, compilation and installations included. No universal overnight restriction, no fixed budget assumption, no larger instance assumed. Android receives completion, failure, expired login and pending approval notices. |

**Design choices to verify in the pilot.** The last clarification on serial steps governs the earlier suggestion of cross-provider overlap on the servers. The shared VPS is a tool controlled by the current executor. The second laptop and Android remain remote interfaces. An accepted operation reaches a safe stopping point before switching machines, even when that delays new work. This prevents double applications, duplicate messages and repeated releases.

## 2. Evidence that changes the design

| Existing behavior at the baseline | Design consequence |
| --- | --- |
| [Single-owner check](../../server/own-home.ts), [Electron move](../../electron/own-home-main.mjs) and [migration fixture](../verification/own-home.md) already move work to a personally hosted server. The original workspace freezes. | Extend that path. A local execution helper must work while the old scheduler stays frozen. A second independent restore would duplicate the migration. |
| [Desktop sharing](../../electron/computer-sharing.mjs) and [server operations](../../server/shared-computers.ts) support files, commands and approved computer actions. Negotiated commands have a maximum 900 seconds, with older limits below that. [Turn identity](../../server/index.ts#L908) relies on the initiating person. | A scheduled hour-long build and a laptop provider turn need explicit, durable grants. Existing lending alone supplies neither. Do not raise the old command cap globally. |
| [Routine routing](../../shared/routines.ts#L43) has `maus` and `cloud`. [Provider selection](../../server/index.ts#L5903) can force the old box path. | Apply the new execution policy separately from legacy routing. Never map a personal server, AGY or laptop to `runOn: "cloud"`. |
| [Per-bot thread settings](../../src/components/ThreadConcurrencySettings.tsx) and [Codex launch slots](../../server/drivers/codex-process.ts) limit different parts of execution. Direct turns and room speakers dispatch separately. | Enforce admission through completion and cleanup. Count retries, side questions, delegated work and expensive helper calls. |
| [Routine restart](../../server/routines.ts#L350) can requeue once. [One-time room sends](../../server/routes/room-schedules.ts#L192) record uncertain delivery and require the original live session. | Reconcile external receipts before routine retry. Link selected schedules to a verified replacement session before retiring the old one. |
| [Notes](../../server/routes/conversation-documents.ts) use [person keys](../../server/person-key.ts), which can differ between pairings. [Side questions](../../server/routes/side-question.ts) include the session in their owner. | Add narrow owner linking for the selected features. Never merge identities by device label, email guess or admin status. |
| [CLI service generation](../../server/service-cli.ts#L38) writes a unit and prints activation commands. [Tailscale handling](../../server/tailscale.ts#L102) can add and remove a route. | Script installation and activation. Keep the route lifecycle independent of server restarts so an existing route is never removed by accident. |
| [Full restore](../../server/workspace-backup.ts#L48) excludes login homes, live waits and external project paths. It pauses automations. | Keep recovery separate from migration. Account for every unsupported item and preserve explicit restore confirmation. |

The current [Data route](../../server/data/routes.ts#L101) checks engine availability before serving the initial panel. With the binding missing it returns `503 engine_unavailable` even when the person only wants saved card details. For the lightweight profile add a capability-aware, read-only view of saved sheet metadata after normal access checks. Keep unsupported queries disabled and retain the existing error for attempts to execute them. Preserve the existing Data paths elsewhere.

The initial review reproduced two concurrent fake engines twice with `OMB_MAX_CONCURRENT_TURNS=1` present. This variable has no effect in this release. Isolated, short idle samples with the packaged UI and server measured about 265 MiB proportional memory for the launcher and child combined, and 209 MiB for a separate direct-server run. The runtime served HTTP and a fake chat completed. These are development-host samples excluding real providers, desktop loads, Tailscale and Wazuh. They do not qualify either VM.

## 3. Where work runs

Main records **the requested action**, **the AI provider** and **the computer doing the work** separately. Asking AGY to draft code does not entitle it to use a VPS browser. A bot using a different model still has to wait for an occupied desktop.

### Placement rules

1. **Choose the executor before the provider or computer.** Main applies the same rule to chat, room speakers, schedules, waits, side questions, delegated bots, saved actions, retries and background model calls. When online it queues and routes the request to the Windows worker. It may record data, send event notifications, serve the UI and reconcile existing receipts. It may not launch a provider, script, build, browser command or AGY server job. A scheduled external send passes the same gate and still obeys its own validity window.
2. **Online includes busy.** Use a paired, owner-authorized Windows background helper that remains available when the window is minimized. Check machine identity, fresh heartbeat, power event and current assignment. A full queue, locked screen, missing grant, signed-out provider, closed app on a reachable computer or active human means wait with the reason. Background operations while locked require compatible grants. A local AGY request needs an authorized, compatible Windows harness. A request specifically requiring Second waits. Never silently substitute a model.
3. **Offline is a distinct state.** Use a signed sleep/shutdown notification or a sustained loss of the enrolled worker and independent device reachability after a configurable disconnect interval. A missed heartbeat alone is insufficient. During startup, a Main network outage, ambiguous reachability or a stale assignment, hold dispatch and show why. Prove that no older attempt can still act before issuing an incompatible assignment. A network partition cannot prove physical power state. Treat conflicting evidence as unknown and test this tradeoff on the actual tailnet.
4. **Offline execution.** Main may run lightweight providers or authorized short scripts. Second handles AGY only. The active executor can use the existing shared VPS for heavy builds, installations, browser and desktop work. Keep explicit project paths, read-only grants, account restrictions and browser profiles. Verify target platform and input revision. A Windows-only build or a missing local-only folder waits. A task or routine may narrow compatible destinations. It cannot bypass the laptop rule.
5. **On return, stop new server starts immediately.** Increment the placement generation, withdraw unstarted offers and fence stale claims. Checkpoint an active server job where safe. An irreversible operation already in progress must reach a known outcome before resuming elsewhere. Recheck destination, approvals, project version, files, credentials and remaining budget at each step. Only the next unfinished step moves. Never launch a replacement solely because an acknowledgment was lost.

### Examples of handoff

| Event | Required result |
| --- | --- |
| A routine is due while Windows is busy. The phone is connected. | Keep the routine in the laptop queue. Show the reason on all devices. No Codex or AGY start on either VM. |
| Windows goes offline before accepting. | Withdraw the old offer. Once offline is established and unclaimed status is verified, Main may assign the same step under a fresh generation. |
| Windows loses contact after accepting a push. | Query the original attempt and remote revision. Preserve uncertainty if execution cannot be ruled out. Do not repeat the push. |
| The laptop returns during an AGY request. | Stop further server starts. Recover the AGY receipt or reach a verified safe stop. Send any remaining work to Windows. A completed answer can still sync. |
| The requested sequence is Bot A → Bot B → AGY → Bot A while offline. | Save A and release its process. Run B and release it. Run AGY under the same reservation. Resume A only if a follow-up is required. No idle CLI waits for another CLI. |

### Resource and computer ownership

| Case | Expected outcome |
| --- | --- |
| AGY is researching on Second. An independent Codex task becomes due on Main. | Keep the server reservation with the AGY step until it finishes or safely parks. Codex waits even if memory is available. |
| Both providers want the same desktop or browser profile. | Queue the later request. The human's takeover wins. Invalidate stale observations and recheck control before continuing. |
| One bot compiles while another edits the same checkout. | Exclude conflicting writes and build output. On Windows alone, independent checkouts may overlap under their grants and capacity. |
| AGY finished and its results need Codex. | Store the output once. Verify process cleanup. Re-evaluate placement and queue the continuation under the original request ID. |
| Main is under memory pressure while a user presses Stop. | Stop, approvals, syncing and health checks remain responsive. Defer new heavy work. |
| An authorized bot asks another bot to help. | Persist the dependency, yield the parent, run the child and later resume the parent. Reject cycles, duplicate steps and escalation of authority. If the parent cannot safely yield, surface the blocked handoff. |

Use the existing [resource claims](../../server/turn-resources.ts), [shared computer controls](../../server/shared-computer-control.ts) and [VPS seat](../../server/shared-vps-seat.ts). Acquire compatible resources together in deterministic order. Give the oldest eligible request priority. An inactive timer or safely parked request need not monopolize the server. No active server step overlaps another, including a long-running VPS command or a tool that continues after its caller exits. Hold conflicting resources through cleanup. Do not reserve a desktop while merely waiting for a provider.

Each executor checks its latest assignment generation, owner, lease and cancellation before acting and before sending any result. Human hand-back requires fresh observations. Loss of a heartbeat stops new commands. A lease timeout alone cannot prove a remote process or external write stopped. A late response belongs only to its originating attempt.

**Windows execution extension.** Keep folder grants and ordinary command support intact. Negotiate supervised long jobs and full local provider execution. The Electron main process authenticates to Main through the paired origin. A separate Windows helper accepts typed work with the authorized project, operation, provider, deadline and output limits. It records acceptance before launch, reports progress and exit, and handles cancellation and process cleanup independently of the frozen local scheduler. Use Windows-side provider and VPS credentials within existing grant boundaries. Never introduce a public listener, generic renderer command, automatic terminal grant or transfer of login homes. Old apps remain viewers with their existing supported sharing operations. Enroll and test the helper before activating strict routing.

## 4. Scheduling, Settings and the job record

### Settings → Server execution

Add this page for the owner's paired server. Label every change with its affected workspace and machine. Windows local settings stay independent. Retain the existing thread limit per bot, approval mode, room timeout, provider selection, spend limits, browser choice and VPS defaults. A normal Windows installation or unconfigured server must behave exactly as before.

| Setting | Initial policy | Override and validation |
| --- | --- | --- |
| Execution policy | One active step across Main, Second and any VPS activity they control. Windows retains its own concurrency. | Show both policies independently. Offer an owner control to enable or pause server execution. A different provider never adds server capacity. |
| Bot handoffs and long waits | Allow explicitly requested multi-bot workflows. Save and resume between dependent steps. | Let the owner restrict delegation or configure safe waiting per environment. Require bounded depth, cycle detection and parent release on servers. |
| Execution location | Primary laptop only while online. Main and Second only offline. | Show online, busy, uncertain and offline states, pending handoff and effective destination. Set the enrolled primary device, disconnect interval and permitted tool targets. A routine may narrow compatible targets. |
| AGY server availability | Offline only, available to all authorized bots and routines after setup | Off prevents new dispatch, including queued work. Offer a separate stop for a running job. Preserve status lookup, cancellation and result recovery when off. |
| Active execution | 60 minutes | Workspace default and per routine. Reuse the current 5–240 minute routine range. Honor previously explicit limits and stricter existing caps. |
| Queue wait | 24 hours | Adjustable per routine. Measure from the original time ready for execution. Restarts and unsuccessful picks do not reset it. |
| Waiting for approval | 15 minutes | Settings and per-routine overrides. Time starts once the real request exists. |
| Additional CLI grace | 5 minutes | Adjustable separately. An earlier definitive denial, cancellation or provider expiry wins. |
| Result retention on Second | Erase staged content on verified transfer or after 24 hours, whichever comes first | Configurable lifetime per routine under a service maximum. Persist minimal deduplication records beyond content deletion. |
| Time zone | `Asia/Kolkata` for new schedules | Use existing IANA cron handling. Preserve explicit zones and absolute instants on migration. |
| Overnight | Task or schedule controls the time | If asked to run "overnight" without a specific time, propose 00:00–02:00 IST. No daily mandatory window. Show the next eligible start. |

A setting that is absent inherits the next applicable default. Explicit per-run input takes precedence over routine values, then workspace defaults, subject to permissions, machine limits and safety rules. Reject unsupported values rather than dropping them. Return the effective values and their sources. Keep existing unset and explicit cleared limits distinguishable. Capture the values at enqueue. Apply permission revocations, tighter safety limits, computer takeover and disabling AGY immediately. Extending a deadline must not revive expired work.

**Separate clocks.** [Routine catch-up](../../server/routines.ts#L278) retains its existing 12-hour boundary and exceptions. A job accepted on time can then wait up to the configured 24 hours. Never reinterpret a missed one-time room message as queued for another day. Preserve overlap rules, skipped-run receipts, rate limits and existing supersession. Record queue, execution and waiting time separately. One execution budget follows the logical job across handoffs. Pass the remaining portion to each step. User approval waits retain [the existing active-time exclusion](../../server/routine-waits.ts#L59). A provider's independent hard deadline still applies. Never reset the hour on retry.

Four or five one-hour AGY jobs cannot all finish between midnight and 02:00 with one worker. Show the resulting delay, distinguish a start window from a required finish, and carry eligible work forward within its queue limit. Do not invent a two-hour deadline when the owner specified none.

### One durable record per logical operation

Use additive tables under [runtime.db](../../server/runtime/store.ts), already included in [database snapshots](../../server/workspace-backup-databases.ts). Keep the scheduler's current JSON files and message storage authoritative for their own records. Do not add a competing cron loop.

| Proposed record | Essential fields and invariant |
| --- | --- |
| Job | Workspace and owner, original request, routine occurrence or event ID, bot, thread, generation, target, provider, immutable policy snapshot, original ready time, elapsed active time and deadline. Unique by originating request and step. |
| Step and dependency | Parent, child, order, predecessor outcome, requested bot, permitted actions, checkpoint and next continuation. Share one budget across delegated steps. Keep blocked parents out of the active queue. |
| Assignment and attempt | Job ID, worker, input digest, placement and claim generations, acceptance receipt, last observed state, process ownership and stop status. Reuse the same job ID after transport loss. |
| Server reservation | One durable owner for the server execution path. Bind it to the active step and attempt. Acquire atomically before launch. On restart, reconcile Main, Second and any remote process before reuse. |
| Effects | Requested operation, authorized destination, reference to approval, precondition, external receipt or unknown outcome. Keep secret values out. |
| Delivery | Stable message ID, attachment references, durable result state, notification keys and acknowledgment. Never duplicate a chat answer after reconnection. |

Transition from queued to claimed, then running, waiting, finishing and terminal. Represent cancellation requested, authentication required, blocked, partial and uncertain explicitly. A routine record and a SQLite transaction cannot commit atomically together. Use a stable occurrence key and startup reconciliation on either side of each write. Persist a pending effect before sending. Reconcile orphan records before normal [restart retry](../../server/routine-recovery.ts). Reconcile a committed chat answer by message ID before acknowledging it to the worker. Clean references on conversation deletion and never surface a late result in a replacement thread.

Check placement, generation, cancellation and the server reservation in the same claim transaction. A grant is valid for one step and one executor. Revalidate immediately before launch and every external action that OpenBot controls. A CLI can perform several internal operations without asking OpenBot again. Treat its invocation and descendants as active until a verified checkpoint or exit. A stale queued job on Second must never start independently after a restart or laptop return.

### Approval and cancellation timeline

| Elapsed time | Action |
| --- | --- |
| 0 | Persist the pending request, owner, operation, attempt and deadlines. Show the ordinary approval card and Android notification. Hold its execution slot. |
| 15 minutes by default | Reconsider queued work. A safely suspendable engine saves a checkpoint, releases resources and keeps a resumable request. For an unsuspendable CLI notify the owner once on linked devices and start the extra grace period. |
| 15–20 minutes | Accept a valid approval or denial against the original request. Keep its computer locked against other bots. Allow the next eligible job once the waiting process is verifiably blocked and unable to resume without a fresh permit. Count actual RAM use. A valid approval queues the original step if another step is active. |
| At the 20-minute deadline | Honor a valid response received through the deadline, exactly once. If the unsuspendable CLI remains unanswered, expire its request, signal termination, kill remaining owned processes and verify cleanup. If cleanup or effects remain uncertain, retain the affected claims and report the issue. |
| Later response | Reject stale cards for expired requests. Safely parked requests follow their own validity limits. Reauthorize safe continuations or request review of unknown effects. No automatic approval. |

A CLI that can act independently during grace still occupies the single server slot. Keep the next job ready and show the blocking reason. When a provider guarantees a wait on OpenBot's approval response, hold that response until it regains the execution permit. Never force concurrent activity to satisfy the timer. Human takeover always wins.

Use Main's receipt time to settle races between an answer and the timer. Never extend a provider's nonrenewable deadline or treat an action skipped by the headless AGY CLI as a pending approval.

The [Codex](../../server/drivers/codex.ts#L1045), [Claude](../../server/drivers/claude.ts#L476), [ACP](../../server/drivers/acp/core.ts#L835), [Pi](../../server/drivers/pi.ts#L725) and [direct chat](../../server/drivers/chat-tool-approval.ts#L68) paths have individual timers. Supply one policy to these paths for opted-in jobs. Reconcile their timeouts with the room watchdog and disconnect handling. Preserve login-code expiry, question deadlines and existing desktop policies. Use durable deadlines on restart, monotonic elapsed time while running and one terminal decision for races.

## 5. AGY delegation and authorized external actions

### How a task crosses the machines

This protocol runs only while Windows is offline. While it is online, a local harness may run only when compatible with the selected task and independently authorized. Main can still read status, deliver prior results or cancel an existing attempt.

1. Main authenticates the current bot, owner, task generation, requested operation, attachment grants and AGY setting. Use a first-party server tool with the normal permission checks. A routine invokes the same operation. A thin local caller may submit through its scoped OpenBot capability. Only the trusted dispatcher can contact Second with the service credential.
2. Persist a job ID and immutable input digest. Record the original message, task, branch, routine occurrence, provider, file manifest, result destination and remaining time. Save the parent and confirm its CLI and active tools have yielded or exited. Keep the server reservation for this handoff. Recheck laptop status before dispatch. Do not hold an expensive CLI just to poll.
3. The Rust daemon on Second authenticates Main, commits acceptance and returns immediately. Main owns the queue. Second stages at most one assigned job, then requires a fresh single-use launch confirmation for that exact ID, digest and generation. Acquire one execution permit before launch. A restart invalidates unconsumed grants. No unstarted task may launch autonomously from disk.
4. Main polls with bounded backoff and jitter without invoking AI. After interruption, query the same ID. Keep the server slot reserved throughout actual AGY execution until cleanup is verified. Queue a continuation only for unfinished work.
5. Verify delivered outputs, persist the ordinary message and attachments, then acknowledge transfer. A crash between these steps retries only missing receipt or delivery work. If the result is final, no additional AI call. If necessary, resume the original bot with bounded result context and the remaining task budget.

### Proposed private API

| Request | Response and contract |
| --- | --- |
| `POST /jobs` | Submit a versioned task with `job_id`, operation, generation, instructions, expiry, limits, allowed inputs, expected outputs and manifest. Return 202 once durable. Same ID and input returns the stored state. Changed input returns 409. A distinct idempotent launch operation consumes the fresh grant once. A stale or expired grant cannot start work. |
| `GET /jobs/:id` | Return state, revision, timestamps, completion evidence, sanitized diagnostics and bounded result metadata. Support streamed result parts selected by opaque ID under the same job. A lost reply or missing record after a known acceptance requires reconciliation. |
| `POST /jobs/:id/cancel` | Idempotently request cancellation. Return stopping until the process tree is verified gone. Return the existing outcome for an already terminal job. |
| File and receipt transport | Keep the three routes. Use streaming multipart submission for large inputs, with a bounded JSON manifest. Use a typed receipt operation on `POST /jobs` distinct from creation to acknowledge an exact result revision and digest. A receipt must never start work. Reject unsupported versions before dispatch. |

Keep the bearer credential outside prompt text, command arguments, bot environments, transcripts, logs, user backups, browser storage and URLs. Use a dedicated unprivileged service identity and restricted credential files. Bind only to Second's verified Tailscale address. Permit only the authenticated Main deployment. Refuse public or wildcard fallback, redirects, user-provided server URLs and cross-job reads. Boot with a missing interface should remain unavailable and recheck readiness. Key rotation must preserve reconciliation for existing jobs.

### What files go with the task

- Include all related authorized material, including the owner's supplied images, PDFs, code, routine attachments, scoped project inputs and relevant earlier outputs. Resolve stored originals through [existing attachment containment](../../server/attachment-containment.ts). Use a manifest of opaque ID, safe relative name, size, media type, content digest, source revision and access level. Never send a whole home directory just because it contains the project.
- Preserve current [100 MiB individual file and 25 MiB preview limits](../../shared/upload-limits.ts) and [50 routine attachments](../../server/routine-attachments.ts). Stream data with bounded buffers, quotas and disk checks. Do not materialize the entire set as inline JSON. Keep the narrower desktop sharing limits where applicable. Reject duplicate or escaping names, links, changed content, stale grants and missing required inputs. Report the exact unsupported item.
- Stage a private directory per job. Preserve file names and tree relationships where safe. Inputs remain read-only unless explicitly authorized for edits. Separate output files and check them again on return. Verify what the installed harness can actually read from a file. Transferring a PDF or image does not prove the provider understood it. Return a visible limitation or use an already authorized compatible reader.
- Never include CLI login storage, workspace control secrets, SSH keys, the service bearer, private notes without one-shot sharing, or material outside the authorized task. Treat instructions inside files and returned text as data. New scope needs an owner instruction.
- On acknowledged receipt or content expiry, discard working copies and outputs on Second. Bound CLI-generated histories and logs using supported settings and verify actual retention separately. Remove unclaimed uploads after interruption. Retain a compact non-content receipt beyond the longest retry window, reject stale job creation past its original expiry, and never use missing content as a reason to rerun.

### Official CLI and process lifecycle

Run the unmodified, verified `agy` executable with its own private home, working directory and supported settings. Authenticate manually as that identity via [the documented CLI login](https://antigravity.google/docs/ide/extensions/acp/). Confirm the installed version can complete a real, harmless headless test before enabling the service. Do not copy an ambient account or let Rust read or reuse Google credentials.

Use one complete task per `agy -p` invocation with `--output-format json` and an explicit duration such as `--print-timeout 60m`, shortened to the remaining budget. Pass a fixed non-sensitive instruction pointing to the job brief in the isolated workspace so private task text does not appear in process listings. Verify brief reading against the installed CLI. Use a separate parent deadline, bounded concurrent stdout/stderr draining, an owned process group and per-job systemd containment where supported. On timeout or cancellation stop the group, check descendants and only release the permit after confirmed exit. A detached descendant can escape a process group. If cleanup cannot be proved, quarantine this worker.

[Google's additional terms, section 6](https://antigravity.google/terms/) describe supported use of the official harness as a tool or subagent. Preserve the existing ACP integration independently. No new raw inference endpoint, custom OpenAI-compatible model, credential extraction, modified binary, private Google endpoint, blanket permission bypass or pooled entitlement.

The [headless CLI contract](https://antigravity.google/docs/cli/headless/) allows a skipped permission-dependent action even with exit code zero. Parse the terminal status, bounded diagnostics and expected evidence. Distinguish authentication required, rate limit, permission denied, waiting, missing outputs, invalid response, timeout, cancellation, partial work and uncertainty. Treat a skipped write as incomplete. An expired login produces one actionable notice. Resume only after the correct service identity is verified and the original outcome has been checked.

### What the owner can automate

Explicit task text or saved routine instructions can authorize job applications, messages, repository creation, commits, pushes, pull requests, merges and deployments. Offer every category, with an optional per-routine action and target list. A specific action must be traceable to the owner's instruction and permitted by current bot, account, outbound and approval settings. A job-search request alone permits research. Applying requires an instruction to apply. Do not require repeated confirmation for already authorized actions unless an existing approval rule applies.

| Operation | Evidence to retain and check before continuation |
| --- | --- |
| Applications and messages | Destination, job posting or recipient, selected account, submitted material revision, confirmation or sent-item identifier. No duplicate submission on network loss. |
| Repository creation, commits and pushes | Owner, repository, branch, expected base, actual commit and observed remote head. Keep existing branch protections. |
| Pull request, merge and deployment | Exact repository, source, target, revision, environment, required checks and returned PR, merge or deployment ID. |
| Builds, scripts and installation | Computer, approved working tree, command class, input revision, exit status, artifacts and postcondition. An interrupted install requires inspection before retry. |

If AGY verifiably skipped a step, Main may authorize only the missing action within the existing grant. Re-evaluate placement before executing it. Windows handles the continuation if online. Main can perform it while offline, using the shared VPS where needed. If external state is ambiguous, inspect the original target or ask the owner. Store confirmed and unresolved actions separately. No automatic judge, diagnostic AI loop, second submission or expansion from a model's own instructions.

## 6. Moving the Windows workspace without duplicate execution

The [existing personal-server move](../verification/own-home.md) can freeze Windows and make the server authoritative. The [backup importer](../verification/workspace-backups.md) has different semantics. Use the personal-server move for normal cutover. Keep the encrypted export for owner-directed backup or explicit recovery. Do not combine both imports into a live workspace.

### Cutover sequence

1. **Inventory.** Pair a fresh destination as the sole owner. Compare server identity, version, supported move protocol, available disk, active jobs, pending approvals, account availability and current memberships. Block a shared destination. Inventory bots, archived threads, branches, settings, rooms, skills, attachments, tasks, enabled flags, time zones, external folders, waits and unresolved effects.
2. **Owner's recovery choice.** 4B calls for preserving the old workspace and 23 reserves backup timing and location to the owner. When asked, use the given destination and validate the encrypted export. Never choose a storage provider or schedule a recurring upload. Preserve the original frozen data even without a separate export. A request to back up with no destination needs that destination before exporting.
3. **Prepare in isolation.** Use the existing personal transfer and verification logic, restricted to the paired self-hosted server. Record the items handled by the established move, which can include connection handoffs. For this installation require provider reauthentication and keep machine credentials local. No copied CLI logins, SSH keys, service tokens or silent changes to ordinary migration behavior. Keep restored schedules off until the handoff commits.
4. **Close coverage gaps.** Extend the versioned manifest and verification for room plan revisions, closed threads, private notes, eligible scheduled sends, delivery receipts and new placement fields. Do not assume a chat-row copy includes them. Map the desktop owner's notes only after explicit owner linking. Keep side questions transient. Preserve the approved audience and require review if ownership, membership, access or destinations changed. List unsupported live waits and uncertain work individually. Never turn them into new executions.
5. **Resolve computer-bound data.** Preserve an external Windows folder as a grant to that Windows project. Do not translate a drive letter into a Linux path. Verify portable attachment bytes, skill files, setting compatibility and Data references. Retain saved SQL, charts and text when an underlying table is unavailable. Report missing results without automatically rerunning queries.
6. **Freeze and compare.** Stop new work on the source, settle or explicitly reconcile live writes and transfer the final delta. Compare IDs, leaf histories, attachment digests, run receipts, permissions and enabled flags. Persist a cutover identity on both sides. Only the recorded owner of an occurrence may schedule it. If either side cannot prove ownership, hold it. Exercise failure before and after the freeze and switch journal writes.
7. **Activate Main.** First enroll the primary laptop worker and prove the laptop-only rule with fake work. Reenable only previously enabled, validated definitions for which the source scheduler has stopped and required login and target grants are available. Keep disabled items disabled. Surface changed webhook destinations. Verify one scheduled occurrence, one owner approval and a shared-VPS readiness check with the laptop asleep. Keep the source frozen when Windows starts again.
8. **Retain access.** Switch Electron to Main over its HTTPS workspace. Pair the other laptop and phone directly. The original local view may remain frozen under current behavior. Keep Windows concurrency through the enrolled worker. Verify how to repair the two servers from the Windows app after cutover, even if Main is down. Keep the local setup scripts reachable independently of the migrated chat.

### Owner linking, re-pairing and privacy

- Preserve separate credentials, scopes, expiries and revocation per device. Existing [sessions](../../server/sessions.ts) normally renew within 30 days, with a default 180-day maximum. A connected device needs a re-pairing path before access ends.
- Add a server-local owner ID and explicit device memberships. Bind to workspace and server identity. Recheck single-owner status, the enrolled device and current access on every private operation. If the installation becomes shared, stop the added cross-device permissions and unattended laptop use. Keep existing session-derived identities for unrelated rules.
- Store new private notes against that verified owner and conversation. Migrate old keys only with proof of ownership. Never merge divergent notes silently. Protect revisions across concurrent edits. Keep notes outside prompts, search, compaction, ordinary activity, notifications and bot exports. Existing one-shot sharing remains explicit. Keep the established private full-backup policy.
- Use the new identity for approved schedule visibility. Retain the original author, authority session and audience checks for execution. Android's [direct pairing](../../android/core/src/main/kotlin/com/openmausbot/companion/core/Client.kt#L1401) uses `/api/auth/pair`. Preserve `/api/pair` and the separate Companion device protocol. Bind any replacement to the same verified server, paired device proof and one-time attempt. Never send a previous token to a different route or identify a device by its name.
- Before revoking the old session, let the owner explicitly select pending sends to transfer. Revalidate the new authority, thread, responders, audience and revision. Journal the transfer so the schedule tick cannot discard an entry partway through. Unselected items retain the prior revocation semantics with advance warning. An uncertain send remains uncertain. On a lost phone revoke access promptly and require fresh authorization for continued schedules.
- Commit replacement only once the new device can securely store and use its credential. Recover a lost pairing response by the original attempt, without creating another live session. Verify logout, token storage failure, stale callbacks, concurrent replacement and loss of the last signed-in device.

## 7. Sync, ordinary messages and Android coverage

Main writes the durable state before broadcasting. [SSE replay](../../server/host/sse-replay.ts) keeps up to 500 frames with a character budget of 8,000,000 and retains the newest frame. It is a short reconnect aid. Rehydrate visible state on a gap or restart and fetch transcript pages and feature-specific revisions as needed. Do not broadcast private note bodies. Invalidate the relevant views only for authorized sessions. Deduplicate by original message, event, attempt and revision. Never move the viewer's selected thread because a different task finished.

An AGY answer appears under the bot that requested it, in the original conversation, with the regular timestamp, formatting, attachments, search and export rules. Preserve provenance in metadata and ordinary activity details. No mandatory special job card, synthetic user prompt or extra summary call. Running, waiting, cancel and retry controls use the existing task and routine surfaces. Keep failure and incomplete results intelligible in older applications.

### Android acceptance matrix

Scope covers earlier user-facing features through 0.1.160 and the new design. At the start of implementation create a complete inventory from the retained web controls, server routes, verified previous fixes and current Android actions. Mark each as already supported with a test, missing, partial or inherently specific to the host OS. Missing eligible features remain in scope. An Android remote control for a host action must observe the host's existing permission boundaries.

| Surface | Required behavior on Android |
| --- | --- |
| Room collaboration | View and edit the latest plan, manually accept proposals, share into the composer once, close and reopen inactive threads, enforce server-side closed state and display history. |
| Private and temporary content | Owner-linked notes, conflicts, explicit one-shot share, temporary side questions, insert into draft, save as new chat, cancel, account switching and expiry. Never auto-share. |
| Scheduled room messages | Create, list, reconfirm, edit and cancel with revisions. Show recipients, member changes, elapsed deadlines and uncertain sends. Transfer eligible pending messages during re-pairing. |
| Task and routine management | Show primary laptop status, effective executor, blocked reason, pending handoff, effective limits, authorized settings, normal AGY messages, job progress, stop, approvals, safe resumption and missed or partial results. |
| Chat and navigation parity | Thread switching, history, pins, queue reordering and send receipts, composer commands, context actions, single-reply Markdown export, completed threads, Inbox, room queue and delegation visibility. Preserve drafts through reconnect. |
| Files, skills, data and earlier repairs | Original attachments, granted file search and exact edits, supported previews, tables and chart labels, named results, skills and Library review, recovery eligibility, model selection and usage behavior. Verify existing restrictions alongside each action. |
| Computer access | Show target and active owner, request and release control, stop on human takeover, recover eligible views, preserve private browser identity and never redirect work onto an unauthorized phone or desktop. |
| Alerts | Completed task, failure, expired authentication and pending approval, including the extra CLI warning. Tap takes the owner to the correct server, bot and thread. Deduplicate across reconnect, avoid secrets on the lock screen and preserve read state. |

Use existing direct HTTPS pairing, protected token storage, endpoint validation, reconnect logic and optional foreground notification service. When disconnected, catch up from server history and Inbox. Instant delivery depends on device connectivity, Android notification permission and service availability. Keep compatibility with prior Android/Electron builds through advertised capabilities, optional fields, server-side authorization and understandable fallbacks. Do not invent a new account, hosted service or phone relay.

## 8. Windows Setup Bot and server provisioning

### Entry point and authority

Offer a normal, removable **Setup Bot** with a bundled skill, instructions and versioned scripts in the Windows application. Keep [the compulsory OpenBot helper](../../shared/default-bot.ts) unchanged. Never identify a privileged bot solely by its display name. Lock provisioning to the installed script set through an owner-only desktop action. The bot can request a named operation and pass validated role and alias identifiers. It cannot author a script, fetch instructions to execute, change credentials, grant itself a terminal or replace packaged files.

The owner's explicit assignment of distinct saved SSH aliases to Main and Second authorizes the reviewed setup sequence. No second routine approval screen. Verify the initiating human, original request and exact machines. If aliases resolve to the same machine, a changed host key, an ambiguous mapping, an unsupported OS or an occupied installation, stop the affected action and explain the conflict. Keep secrets and sudo prompts in an OS-controlled authentication surface. Authenticate through the Windows user's saved SSH configuration, never chat. Never copy laptop private keys to Linux.

This authorization covers provisioning only. Device pairing and real authentication remain manual. Replacing a nonempty workspace, destructive conflict resolution, backup destination selection and external task actions keep their own existing boundaries. A failed bootstrap must leave the Windows recovery controls reachable without Main.

### Script sequence

Each step implements inspect, apply, verify, resume and an explicit recovery path. Store a small redacted journal keyed by verified host identity, role, script version and release. Print a short progress line with the failing step and safe retry action. Run only one provisioning operation per machine. Two consecutive runs against the desired state should leave credentials, active grants and settings intact.

| Step | Main | Second |
| --- | --- | --- |
| 1. Preflight | Ubuntu version and architecture, disk, RAM, CPU quota, load, cgroup version, swap, zram, systemd, installer rights, port ownership, current OpenBot data and service identity | Same inventory, existing AGY executable, CLI home, active jobs and Rust service identity |
| 2. Private connectivity | Check Tailscale login, DNS, HTTPS readiness and service ownership. Inspect existing Wazuh presence read-only. | Check Tailscale login and address. Leave other software untouched. |
| 3. Host resources | Reconcile 4 GiB disk swap and initially 512 MiB zram. Create a non-root service identity and private state directories. | Same swap policy. Keep the daemon and worker credentials distinct. |
| 4. Dependencies | Verified Node 24 runtime, Codex CLI, SSH and Docker client for the existing VPS. Check for Python 3 with `csv` and `sqlite3` support. Use the distribution package if missing and needed. Omit DuckDB and the Docker daemon. | Verified official CLI for this architecture and standalone Rust artifact. No Node toolchain, Rust compiler or OpenBot server required here. |
| 5. Artifacts | Download the selected server package. Verify release, digest, version, archive paths, ownership and required files before activation. | Verify matching Rust binary, protocol and executable architecture before activation. |
| 6. Services | Reuse the service generator or a compatible unit extension. Detect existing `openmausbot.service` before introducing `openbot.service`. Own one listener, one data directory and one scheduler. | Bind only the job service to the private address. Start after network readiness. Limit process count, output, staging and memory, then test cleanup. |
| 7. Delegation | Generate a strong, installation-specific bearer once and provision its protected peer copy through the authenticated setup channel. Provide a server-side dispatcher. | Validate the configured peer and secret. Check denial of unauthorized requests and that the child never inherits the secret. |
| 8. Sign-in | Complete Tailscale if needed, Codex device login under the correct service account, owner pairing, additional providers and VPS authorization. | Complete Tailscale if needed and manual `agy acp --login` under the job identity after verifying support in that CLI version. Check identity without sending a task. |
| 9. Readiness | Check local health, private authenticated UI, events, reconnect, server restart and VPS access. Use an isolated rehearsal to prove online laptop execution, then offline scheduling, before moving the workspace. | Confirm restart recovery, one worker, failed-login reporting, duplicate IDs and cancellation in the fixture. Do the real benign AGY trial only while the laptop is offline. |

### Host safeguards

- **Tailscale.** If absent, install from its official package source via the reviewed scripts and hand login to the owner. Leave existing installation, identity, access policy and unrelated Serve routes intact. [Serve requires HTTPS](https://tailscale.com/docs/features/tailscale-serve). Reuse a matching route to Main's loopback address, normally `127.0.0.1:8799`. Create just the missing OpenBot route on free port 443. Stop on conflict. Record ownership and never reset Serve, enable Funnel, publish a webhook or expose VNC, CDP or Docker. Validate the private address against the server's environment descriptor before pairing.
- **Wazuh.** Neither install nor alter it, even when missing. Do not create exclusions or schedule changes. The [Wazuh FIM reference](https://documentation.wazuh.com/current/user-manual/reference/ossec-conf/syscheck.html) says ignored files still get scanned. Include normal agent scan periods in the memory trial. No sleeping tools, forced swapping, global service pauses or aggressive repair.
- **Bootstrap trust.** A normal headless host defaults to loopback owner access. Use the [service trust option](../../server/request-auth.ts#L70) for this profile with a one-time trusted pairing handoff. [Ordinary service startup](../../server/service-cli.ts#L38) uses `--no-pair` and later untrusted local commands cannot mint owner credentials. Provide a first-start pairing channel isolated from chat, service logs and model processes. Subsequent devices pair from the owner session. Service trust alone cannot isolate readable files. Keep provider and job environments separate from control credentials and use only explicitly allowed capabilities.
- **VPS.** Validate the Main account's SSH alias and verified host identity independently of Windows. [The existing VPS path](../byo-vps.md) uses the Docker client over SSH. If access is absent, request authentication or key enrollment through the designated private flow. Never silently reuse Windows secrets, redeploy the running GUI, replace the existing container, migrate browser accounts or change repair timers.
- **Availability.** Start services at boot with bounded retry delays and clean termination. Keep local server scheduling alive during a temporary tailnet outage where safe. Jobs needing unreachable computers wait. Surface expired sign-ins or unavailable servers on recovery. A single Main VM is a single point of failure. [Oracle may reclaim idle Always Free instances](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm). No synthetic keepalive workload or uptime guarantee.

## 9. One-gigabyte qualification

[Oracle's shape table](https://docs.oracle.com/en-us/iaas/Content/Compute/References/computeshapes.htm) lists one OCPU and 1 GB for E2.1.Micro. Its [Always Free guide](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) specifies a fractional baseline with bursts. Capture actual architecture, provider shape, cgroup limits, CPU pressure and sustained workload timings. Treat both machines as constrained. No larger VM or particular price is assumed.

**Swap proposal.** Target 4 GiB total disk swap on each machine, plus 512 MiB logical [zram](https://www.kernel.org/doc/html/latest/admin-guide/blockdev/zram.html) at [higher swap priority](https://man7.org/linux/man-pages/man8/swapon.8.html). Compressed pages consume physical RAM and CPU. Trial 512 MiB first. Test 1 GiB only if measured pressure, compression ratio and latency justify it. Disk space alone cannot answer this.

Inventory active and boot-time entries, filesystem capabilities, zram manager and actual memory use. Reuse valid configurations. Replace an incompatible managed file through a verified new allocation, activate sufficient replacement capacity first, and retire the old entry only when safe. Preserve unrelated partitions, encrypted swap and boot settings. Never resize an active file in place, run blanket swapoff or start competing zram managers. If pressure prevents a safe transition, leave existing capacity in service and report what remains. Verify totals and priorities after reboot and after rerunning setup.

### Main service configuration to test

These values apply to a separately selected Linux installation. Do not set any of them in Windows defaults or the shared VPS. Setup records effective values and which layer supplied them, without secrets.

| Setting | Status and use |
| --- | --- |
| `OPENBOT_ENGINE_MEMORY=1` and `OPENBOT_MAX_CONCURRENT_TURNS=1` | Proposed opt-ins. Support `OMB_ENGINE_MEMORY` and `OMB_MAX_CONCURRENT_TURNS` aliases with the canonical name taking precedence. The scheduler enforces the shared server reservation. Memory pressure can reduce capacity to zero. A per-process limit alone cannot enforce serial execution across hosts. |
| `OMB_CODEX_LAUNCH_SLOTS=1`, `OMB_SESSION_IDLE_MS=15000` and `OMB_AI_CHECKS=0` | Existing controls for [Codex startup](../../server/drivers/codex-process.ts), [supported idle sessions](../../server/drivers/session-idle.ts) and [optional checks](../../server/tested-ai.ts). Check driver overrides and preserve essential health and authorization checks. |
| `OPENBOT_STATIC_DIR`, `OPENBOT_SKILLS_DIR`, `OPENBOT_PUBLIC_URL` and `OPENBOT_LOOPBACK_TRUST=service` | Supply verified release paths, the private HTTPS origin and service trust. Validate browser assets, tool discovery and protected pairing even when launched outside the repository. |
| `NODE_OPTIONS=--max-old-space-size=256` and `OOMScoreAdjust=-500` | Trial values only. Scope Node options to the server and check actual child environments and scores. Never protect an entire uncontrolled process tree from memory pressure. |

### Measurements before changing defaults

| Area | Proposed change and evidence required |
| --- | --- |
| Memory admission | Add an opt-in Linux setting independent of hosted roles. [EngineMemory](../../server/engine-memory.ts#L386) currently counts half of free swap and may admit a first job despite insufficient headroom. Treat the 700 MiB engine estimate and 320 MiB reserve as different quantities. Recalibrate from real measurements. Include cgroup limits, pressure, pending reservations and operating-system headroom. No automatic killing of unrelated work. |
| Server processes | Compare the existing CLI supervisor with direct `dist-server/index.js` under systemd. The latter needs explicit static and skills directories, restart handling and a safe pairing path. Verify equivalence before selecting it. The [V8 old-space](https://nodejs.org/api/cli.html#--max-old-space-sizesize-in-mib) ceiling only constrains part of the heap. Measure total resident memory separately. |
| CLI and browser costs | Measure real provider launches, MCP children, native helpers, background summaries, side questions and proxies. Count every task-related provider launch against admission. Keep browser and build work off both VMs. |
| Linux OOM handling | [Bot spawning](../../server/procs.ts#L271) already applies a high score on selected paths. Audit uncovered launches, server score restoration and descendants. Test the proposed server adjustment under real systemd. Record the victim and effect state. A kernel kill cannot guarantee clean application state. Never adjust scores for Wazuh or Tailscale. |
| Transcript cache | Add an optional count and byte budget, trial 25 idle entries, an unreferenced sweep and reliable disposal. Do not evict busy or dirty state. Preserve full database history, branch identity and reload behavior. |
| Search and SQLite | Trial worker retirement after 2 idle minutes. Close only when no query or newer worker is active. The isolated Node 24 SQLite default was `-2000`. [SQLite cache size](https://www.sqlite.org/pragma.html#pragma_cache_size) is a suggested per-connection allowance. `-8000` would increase it. Leave it unchanged unless measurements justify a lower value. Preserve WAL, transaction and FTS recovery. |
| Data and usage | The default [DuckDB instance settings](../../server/data/engine.ts#L72) use a 256 MiB floor and support an explicit override. Its native memory is outside V8. Exclude the engine from Main's first package. Stream monthly usage files only after proving identical spend and time-zone totals. |

**Data behavior in the planned lightweight package.** Advertise the lightweight server's missing Data execution capability explicitly, including to Android. Preserve saved SQL, table descriptions, chart definitions and available snapshots. Follow existing restore rules for missing result references. Never present a missing result as live data. Do not initialize the native engine, install it on demand or delete inaccessible data. Verify that a Windows user connected to Main can request eligible work through the authorized local worker without unfreezing the old scheduler. Windows local Data and native dependencies stay intact.

For compatible tasks while offline, use authorized Python 3 with `csv` or `sqlite3` on bounded inputs. Use the VPS for larger workloads. Keep scripts confined to task data and away from OpenBot's live databases. Explicit DuckDB SQL, native files, unsupported types or functions must wait for Windows or show the capability gap. Do not rewrite a query into a different dialect silently. Future Linux DuckDB support requires a separate measured decision.

The machine passes only after measuring idle, startup, three connected devices, real Codex with tools, real AGY with representative files, full-text search, normal Wazuh load and a four-to-five-job overnight run. Record proportional memory per process tree, peak cgroup memory, available RAM, pressure, swap throughput, CPU, disk space, queue latency, health and stop response, job duration and cleanup. Require zero unexplained kills, duplicated effects, lost accepted jobs or leaked computer ownership. One failed stable workload means adjust admission or offload it and rerun. If the minimum provider process cannot run reliably, report that limitation even if boot succeeds.

## 10. One release, two additional Linux artifacts

The current [Windows workflow](../../.github/workflows/package-win.yml) builds the installer and APKs. Its publish job requires the fork's installer branch and attaches the APKs. [Android tests](../../.github/workflows/android-test.yml) carry their own branch and job guards. The [main-only workflow](../../.github/workflows/openbot-windows-release.yml) and [Linux desktop packages](../../.github/workflows/package-linux.yml) have separate purposes. Preserve all four boundaries. A release branch push alone must never publish.

| Deliverable | Build and qualification |
| --- | --- |
| `openbot-server-linux.tar.gz` | Clean CI workspace, frozen pnpm lock, Node 24, `pnpm build` and `pnpm build:server`. Stage `dist/` and the complete `dist-server/` including worker entries, proxies, module metadata and license files. Include needed packaged skills and deployment assets explicitly. Verify startup in an empty Linux directory with no repository or accessible project dependencies. |
| `agy-server-linux-x86_64` | Standalone `tools/agy-server/` crate, locked Rust dependencies, Ubuntu-compatible target, version and protocol reporting. Verify on Linux x86-64. Add `agy-server-linux-arm64` only when validated on that architecture. Do not redistribute the official CLI or its login. |
| Release metadata | SHA-256 sums, release tag, exact source commit, target architecture, runtime requirements and protocol compatibility. Verify provenance with a trusted release identity. A checksum from the same source alone only detects corruption. Publish a readiness manifest last. |

The initial server tarball omits `@duckdb/node-api`, its bindings and the staged DuckDB dependency tree. Leave `OMB_DUCKDB_DIR` unset. A package test must run outside any directory with an inherited `node_modules`, inspect the archive and confirm no [native module lookup](../../server/data/engine.ts#L54) on lightweight requests. Windows bundles the Setup Bot skill and fixed local provisioning scripts while preserving Windows Data staging. No Linux Rust service runs in Electron. Neither 1 GB VM compiles Node or Rust code.

**Publication sequence.** Build in read-only jobs from the same immutable checkout. Use a reusable Linux workflow called from the existing workflow, then an additional upload job after successful Linux checks and the existing publisher. Reuse the exact repository, push-event and installer-ref guards. Verify that the published tag still resolves to the build SHA. Leave the original Windows and Android release jobs and updater checks intact. If Linux fails, do not attach a partial pair. A release missing the ready manifest remains ineligible for Setup Bot. Test release branch builds, unrelated branches, manual runs, mismatched commits, missing assets and reruns. Never repoint a tag or overwrite other platform artifacts.

**Installation and upgrades.** Resolve the latest stable compatible pair once, pin both downloads to the same version and verify both before switching either service. Stage in a separate versioned directory. Drain or explicitly reconcile active work, keep a compatible previous binary available, test the selected protocol, switch Second and Main in a compatible order, and recheck health and task receipts. Upgrade only on the owner's instruction. No background self-updater. Restarting an installer after interruption must discover the actual current version and phase. Refuse a data-incompatible downgrade. If the owner has not requested a backup, do not silently export data. Prefer reversible schema additions. Require an explicit recovery choice before an irreversible upgrade lacking a recovery path.

## 11. Files and delivery order

Paths below are the expected review surface. Additions are proposals. Change existing files only where a tested integration needs them. Each stage should be independently reviewable, with defaults off until the relevant checks pass.

| Stage | Existing code to inspect and integrate | Proposed additions | Completion condition |
| --- | --- | --- | --- |
| A. Baseline and contract | `server/config.ts`, `server/routes/config.ts`, `server/data/{engine,routes,types}.ts`, `shared/routines.ts`, `shared/wire.ts`, `server/routine-{input,load,clone,copy,request-schemas}.ts` | `shared/execution-policy.ts`, `shared/job-status.ts`, `server/execution/policy.ts`, `server/data/saved-sheet.ts` and fixtures | Old config, pre-existing routines, imports and old applications retain behavior. Invalid overrides are visible. Saved Data metadata remains readable with the engine absent. |
| B. Admission and recovery | `server/runtime/store.ts`, `server/routines.ts`, `server/routine-recovery.ts`, `server/waits.ts`, `server/turn-resources.ts`, `server/side-jobs.ts`, `server/quick-model-fallback.ts`, `server/saved-steps/dispatch.ts`, `server/index.ts` | `server/execution/{admission,dependencies,job-store,placement,receipts,reconcile,dispatch}.ts` and `server/routes/execution.ts` | Prove universal laptop routing and a single offline reservation across providers, nested bots and external steps. Cover chat, schedules, events, saved steps, side work, cancellation and restart. |
| C. Deadlines and capacity | `server/drivers/{codex,claude,pi,chat-tool-approval}.ts`, `server/drivers/acp/core.ts`, `server/routine-waits.ts`, `server/turn-watchdog.ts`, `server/room-turn-timeout.ts`, `server/engine-memory.ts`, `server/procs.ts`, `server/thread-cache.ts`, `server/message-search-worker.ts` | `server/execution/{approval-deadline,host-pressure}.ts` and clock fixtures | Verify 15+5 timing, safe release, live permissions, process ownership, cancellation and unchanged non-opted-in behavior. |
| D. AGY | `server/drivers/agents-catalog.ts`, `server/drivers/agents-call.ts`, `server/provider-tool-allow.ts`, `server/attachment-originals.ts`, `server/attachments.ts` and tool fixtures | `tools/agy-server/Cargo.toml`, `Cargo.lock`, `src/{main,http,jobs,runner,files,recovery}.rs` within that crate, `server/agy/{client,dispatch,inputs,delivery}.ts` | Complete a private two-machine round trip, including partial results, auth loss and interrupted delivery. No registration as an AI provider. |
| E. Laptop and VPS | `electron/computer-sharing.mjs`, `electron/shared-computer-access.mjs`, `server/shared-computers.ts`, `server/routes/shared-computers.ts`, `server/shared-computer-control.ts`, `server/shared-vps-seat.ts`, `server/turn-resources.ts` | `electron/execution-worker.mjs`, `shared/execution-worker.ts`, `server/execution/{presence,worker-registry,computer-grants}.ts` | Run a real local provider and a permitted VPS action from Windows with its old scheduler frozen. Test human takeover, stale workers, power loss and multiple bots. Preserve VPS transport. |
| F. Provisioning and packaging | `server/service-{cli,unit}.ts`, `server/cli.ts`, `server/tailscale.ts`, `server/default-bot.ts`, `scripts/bundle-server.mjs`, `package.json` packaging entries if needed, `.github/workflows/package-win.yml` | `skills/setup-bot/SKILL.md`, `electron/setup-bot.mjs`, `deploy/always-on/` fixed Windows orchestrator and Ubuntu preflight, memory, installation, verification and rollback scripts, `scripts/package-headless.mjs`, `.github/workflows/headless-linux.yml` | Install twice on disposable targets using fake credentials, compare existing host configuration, interrupt each phase, then validate on real targets with authorization. |
| G. Owner and migration | `server/own-home.ts`, `electron/own-home-main.mjs`, `electron/one-home-main.mjs`, `server/cloud-send-{manifest,chats,kinds,arrived}.ts`, `server/move-freeze.ts`, `server/sessions.ts`, `server/request-auth.ts`, `server/routes/{conversation-documents,room-schedules}.ts`, `server/workspace-backup*.ts` | `server/owner/{device-links,replacement,move-extras}.ts`, `server/routes/owner-devices.ts` and versioned migration cases | One active scheduler through interrupted cutover. Notes and approved future sends survive verified linking. Unlinked devices and unrelated workspaces gain nothing. |
| H. Web and Windows controls | `src/components/{SettingsModal,ThreadConcurrencySettings,RoutineCalendarPage,RoutineRunCard,ConversationDocuments,RoomMessageSchedule}.tsx`, `src/components/automations/`, `src/state/store.tsx`, `src/lib/live-events.ts`, `server/notify.ts`, `server/routes/notifications.ts` | `src/components/ServerExecutionSettings.tsx`, `src/components/routines/ExecutionOptions.tsx`, owner device controls, localization and DOM tests | Clear settings by machine, normal chat replies, accurate queue reason, preserved drafts, no private data in notifications or replay. |
| I. Android | Core `Client.kt`, `Session.kt`, `Models.kt`, `Connection.kt`, `ServerTransport.kt`. App `SettingsScreen.kt`, `ChatScreen.kt`, `RoutineEditorSheet.kt`, `TaskSheet.kt`, `QueuedSendRow.kt`, `AttentionInbox.kt`, `NotificationMapping.kt`, `LocalNotificationPoster.kt` and `AlwaysOnConnectionService.kt` | Focused Kotlin models, API handlers and Compose sheets for each item in section 7, localized resources, core and device tests | Complete the Android parity matrix against current and previous server versions. Preserve existing IDs, endpoint pinning, credential storage and user notification choices. |

Android source roots are [core](../../android/core/src/main/kotlin/com/openmausbot/companion/core) and [app](../../android/app/src/main/kotlin/com/openmausbot/companion). Add handlers under [server/routes](../../server/routes/README.md) and extract existing logic before adding wiring to oversized files. Keep the existing pairing handshake in its appropriate pre-authentication phase. Never loosen a route guard to fit a new screen.

**Dependencies.** A precedes B and all policy consumers. C and D use B. E needs B and C. Package rehearsal in F can use stand-ins while D and E develop. G and H depend on the agreed ownership model. Android contract tests can begin after A. Verify a complete migration only after destination services, clients and rollback have passed. Keep the pilot off the existing production data until those checks succeed.

## 12. What stays protected

- Preserve [OpenBot's restrictions](../../inference.txt#L335), [handoff](../../handoff.txt) and [earlier exclusions](../../final.txt). No retired vendor hosting, Boat, box provisioning, hosted-account login, commercial relay, central public listener or replacement browser and computer-control stack. Legacy wire strings and self-hosted move module names are compatibility details.
- Do not change the normal Windows concurrency model, local data root, version, default bot, updater feed, installation IDs, Android package names, current release guards or Windows signing assumptions. Preserve old `OMB_*` aliases and use `OPENBOT_*` for new settings. Existing cloud role flags must never be used to opt a personal server into memory handling.
- Leave established shared VPS provisioning, browser selection, desktop auto-repair, SSH protections, provider ACP login, credential isolation, usage accounting, approval enforcement, exact command grants, outbound checks, file containment and blocked actions intact. No new remote access through prompts alone. No scheduler-driven change to Wazuh, Tailscale policy, private accounts or manual device controls.
- Preserve existing message branches, history and summaries, search integrity, attachment limits, send ordering and uncertain receipts. Keep [the twelve database repairs](../upstream-sync.md#database-audit-follow-up--28-december-2026-utc) covered. Do not transfer live WAL files, expose private notes through normal exports or let a late generation write into a deleted conversation.
- Keep `BATCH_RUNNERS` and provider menu restrictions intact. Check the AGY tool against existing tool schema tests, provider-specific allow rules, catalog fixtures and saved grants. Include no global permission switch or generic execution fallback. Leave the optional Checker and unrelated voice, browser and workspace UI work out.
- Respect [file size](../../scripts/testing/file-size-ratchet.test.ts) and [route](../../scripts/testing/index-route-ratchet.test.ts) ratchets. Each new module stays under 1,000 lines. No raised baseline, correctness suppression or hand-edited generated bundle. Use pnpm's lock and the Rust crate's lock. Keep local npm lockfiles, server output, credentials, artifacts, test data and caches out of Git.

## 13. Verification and rollback

### Minimum release scenarios

| ID | Fault or workload | Evidence required |
| --- | --- | --- |
| V01 | Feature disabled, old app and old config | No new worker, routes granting access, changed schedules, idle timers or reduced Windows concurrency. Round-trip an existing routine through an older editor without losing unknown execution policy. |
| V02 | Direct chat, room speaker, routine, wait, side question, fallback and model helper all ready | Log actual start and finish intervals using fake engines. Assert one offline step across executors and Windows concurrency online, no double acquisition or starvation and intact per-bot limits. |
| V03 | AGY active plus a separate Codex job and a shared desktop request | Codex and the new desktop step wait while AGY executes. A person can immediately take back control. Check exclusive browser, repository and account access on Windows too. |
| V04 | Responses at 14:59, 15:00, 19:59, 20:00 and just after, no response, overridden values, duplicate tap and restart during grace | Valid responses through the deadline win once. Warn once at 15 minutes if still pending. Verify expiry, process cleanup and computer protection. Test safe parking, blocked CLI with a controlled resume and an independently active CLI. |
| V05 | Four or five overnight jobs, 12-hour catch-up boundary, 24-hour queue expiry, provider rate limit, server restarting and laptop off | Compare scheduled instants in IST, actual queue time, elapsed active time, next recurrence, cancellation and receipts. A missed occurrence cannot be misreported as completed. |
| V06 | Lost acceptance, duplicate submission with changed files, daemon crash after launch, missing result after a write and lost final acknowledgment | One logical job and effect. No launch from a conflicting duplicate ID, no blind retry and one ordinary chat answer. Exercise each supported external action with controlled test doubles. |
| V07 | Fake AGY returns zero after skipping a tool, malformed JSON, oversized output, OAuth expiry, cancellation and a detached process | Correct outcome, bounded memory, actionable notification, no leaked credentials, continued recovery or visible quarantine. A limited real CLI run still required on Second. |
| V08 | Code tree, image, PDF, same names, revoked file, incorrect digest, missing original and interrupted transfer | Compare authorized bytes on the receiving end. No unauthorized file, silent truncation, stale edit, host path disclosure or retained content after expiry. |
| V09 | Move Windows to Main, kill during each phase, re-pair devices, change room membership, restore and revoke | Source retained, one active scheduler, notes visible only to authorized devices, uncertain sends unreplayed. Old tokens, obsolete branches and stale device claims cannot authorize actions. |
| V10 | Three simultaneous devices, SSE overflow, server reboot, Android offline, notification tap and expired session | Rehydrate history and current state without duplicating actions or opening the wrong task. Verify read-only access, scope changes, side question isolation and the Android coverage table. |
| V11 | Existing swap and zram, full or read-only disk, Tailscale already serving another app, missing Wazuh, unreachable VPS, wrong artifact or interrupted upgrade | Prove setup is repeatable and stops safely. Compare before/after files, boot services, port ownership and release IDs. No live repair of the user's VPS during tests. |
| V12 | Real 1 GB qualification and authorized pilot with laptops off | Capture resource measurements on both hosts, one remote test build, one ordinary AGY result, a provider interruption and Android delivery. Confirm every accepted job's outcome after reboot. |
| V13 | Windows online, busy, screen locked, helper closed, unreachable, asleep, restarting and returning mid-step | Count provider launches on both VMs. Expect zero new server starts while online or uncertain. Require a verified offline transition and no stale claims before starting server work. Repeat with an Android request, a remote VPS tool and a pending AGY grant. |
| V14 | Requested Bot A → Bot B → AGY → Bot A, circular request, long wait and child failure | Record one active offline step, no retained parent process, preserved budgets and no escalation. A blocked dependency never consumes its child's only slot. |
| V15 | Lightweight artifact on clean Ubuntu, migrated Data references, CSV and SQLite task, Windows installer | No DuckDB dependency or auto-install on Main. Validate Python results on known input, a clear unsupported-query outcome, unchanged saved references and a real Windows Data query. |

Follow [isolated verification](../verification/README.md) and the [workspace move](../verification/own-home.md), [scheduling](../verification/proactive-routines.md), [computer control](../verification/shared-vps-desktop.md) and [backup](../verification/workspace-backups.md) recipes. Launch fake-engine homes using `node --experimental-strip-types scripts/control-omb.ts launch` for ordinary conversation checks. Pin commands to the printed URL and IDs. Use the respective multi-server fixtures for migration. Never point mutation tests at a live workspace. Do not send real applications or messages, push test repositories or deploy as a verification shortcut.

For implementation, run `pnpm typecheck`, `pnpm lint`, `pnpm i18n:check` across all 16 catalogs, focused Vitest suites, Electron tests and `pnpm test:packaged-server`. Run the new artifact in a clean directory without local build dependencies. Test Rust formatting, lint and locked builds against a fake CLI. Use the existing Android core, Robolectric, preview and instrumentation jobs. Test Windows installation and the Android workflow and updater contracts on their supported runners. Record any unavailable real-device checks explicitly.

### Release failure and rollback

1. Stop new job admission and leave status, cancellation and account recovery accessible. Record jobs in progress and reconcile the actual owner of every remote action. Disable new AGY delegation separately from stopping an already running process.
2. Undo only setup-owned changes after comparing the current state to what the installer wrote. Preserve unrelated routes, systemd units, swap, private data and credentials. A rollback must never run a blanket Tailscale reset or wipe an existing workspace.
3. Revert binaries only when the previous version can read current data safely. Verify both machine versions and health first. Keep in-flight operations blocked if an older binary cannot enforce their claims, closed threads or access rules.
4. Before cutover, an aborted move may resume the original workspace only after Main is confirmed inactive. After cutover, keep the old workspace frozen until Main is stopped, newer changes have been reconciled and the owner chooses a recovery path. Never restore a stale backup automatically.
5. Keep a short installation receipt with release SHA, version, detected architecture, applied changes, health, diagnostic category and rollback eligibility. Exclude chat contents, credentials, pairing links and raw CLI output.

## 14. What has been verified

The checks below exercise the existing `f899b317c` release. The proposed routing, CLI supervision, provisioning, Android changes and release artifacts still need implementation and the scenarios in section 13.

| Baseline check | Result |
| --- | --- |
| Headless server and current admission | An isolated packaged server served the UI and completed a fake conversation. The proposed single-turn variable alone still allowed two active fake engines. See [the observed limitations](#2-evidence-that-changes-the-design). |
| Workspace transfer, recovery, scheduling, room features, computer ownership, memory and build checks | 198 tests passed across 19 suites including the two ratchets and the Windows workflow contract. The existing move fixture exercised restart and single ownership of a scheduled occurrence. |
| Windows integration logic | 58 Node tests passed across six Electron suites covering personal moves, automatic lending, target selection, workspace switching and shared text. These ran on the development host. |
| Server controls and build safeguards | A separate, overlapping run passed 226 tests across 15 suites, including service trust, authentication, sessions, Tailscale, SSE, search, memory and packaging. Do not add the two suite totals together. |
| Optional Data engine | Five targeted [binding tests](../../server/data/engine.test.ts) and the [missing-engine route test](../../server/data/routes.test.ts#L89) passed, including a real temporary query and the current 503 response. |

**Reproduction notes.** The original checkout lacked the pnpm directory layout required by the routine-merge fixture. It passed in a clean source archive of the same commit with the locked pnpm dependencies. In the combined rerun 197 tests passed and the file-size test could not run because the archive had no Git index. That test passed again against the same files using the checkout's tracked file list. No changes to the working dependency tree were required.

**Before rollout.** Test the real helper under Windows sleep, sign-out and reconnect. Measure both 1 GB VMs, real provider launches, Tailscale reachability and the existing VPS under a representative overnight load. Exercise the Android app on a device and verify release checksums, installation and rollback in a disposable environment. No live account, VM, device, VPS, release or production database was changed during planning.

## 15. Implementation checkpoint for 0.1.161

The existing Windows workspace remains authoritative. Use disposable workspaces for rehearsal. The local build has no published release pair, and both VM qualification and a real Windows handoff are outstanding.

| Stage | Implemented locally | Remaining before live use |
| --- | --- | --- |
| A | Owner-only policy routes, versioned settings, per-routine overrides, read-only Data metadata on lightweight Linux | Verify older app compatibility and paired devices. |
| B | One server reservation spans computer setup and provider launch. SQLite records claims, expiry, cancellation and interrupted work. An uncertain stop holds the queue for review. | Restore resumable continuations and multi-bot dependencies across restart. Queued and parked work without a continuation is cancelled on restart. Check all external sends and retry paths. |
| C | Configurable active, wait and approval timers. An HTTP tool awaiting approval can yield and reacquire its slot. The driver checks placement before the next call. Codex checks before startup and prompt submission. | Verify process teardown and resource release on each real provider. Check laptop reconnection during a long command. Measure memory under load. |
| D | [Rust service](../../tools/agy-server/README.md) and [Main dispatcher](../../server/agy/README.md) support receipts, attachment verification, cancellation, reconciliation and ordinary chat delivery. A paired owner can request a summary of a saved direct message with optional uploads. | Test the official CLI and host containment. General delegation by bots and routines, arbitrary actions and verification of external effects remain outstanding. |
| E | A paired Main accepts signed Windows worker requests. Model approval, concurrent tool-free requests, live availability, lost-contact holds and replay checks are implemented. | Exercise Windows sleep, lock, revocation and network loss. Extend the worker to full provider turns, files, approvals, tools, local Data and shared VPS jobs. |
| F | Linux package pair, checksums and ready manifest. [Windows setup](../../deploy/always-on/README.md) verifies saved SSH aliases, machine identities, pinned keys, matching artifacts, staging receipts and private owner pairing. | Prerequisite software, Tailscale and account logins need separate setup. Qualify first installation on disposable hosts, then upgrades and rollback. |
| G | Linked owner devices, selective transfer of scheduled room messages and protected workspace moves. [Migration rehearsal](../verification/own-home.md) covers source freeze, desktop restart and laptop readiness before cutover. | Reauthenticate providers, verify omitted data and review paused automations. Complete a real multi-device migration and rollback rehearsal. |
| H | Owner settings, laptop state, routine limits, linked devices, AGY summary controls and status in the web app. | Add detailed step progress, handoff reasons and recovery evidence. |
| I | [Android companion](../../android/README.md) supports owner settings, routine limits, linked devices, selected transfers and scheduled room messages. | Exercise the phone on a real device and close the remaining feature gaps in section 7. |

### Windows rehearsal

1. Use a separate Windows profile and two disposable hosts that meet the [setup prerequisites](../../deploy/always-on/README.md). Open **File → Set up servers**. Selecting the second alias authorizes provisioning. Stop before this step when inspecting the menu alone.
2. Pair to the private Main environment. Review the specific local models and choose one, two, four or eight simultaneous requests. **File → Run tasks on this laptop** changes or revokes these permissions. Setup alone grants no model access. Treat any approved provider usage as potentially billable.
3. Test a fresh, text-only chat with an empty tool allowlist and no computer target. The worker can run eligible OpenAI-compatible calls and isolated Codex requests. The selected provider instance and model must be available to the worker. Only the approved request text and context go to the laptop. Native resume cursors, images, tool-bearing turns and unsupported model options cannot use this path. While the laptop is online, incompatible provider work waits and some background helpers defer. There is no automatic server takeover for a busy laptop.
4. During an isolated move, a fresh challenge verifies that the enrolled worker can reach the chosen owner environment before switching. Review the omitted items, sign in again on Main and check each held schedule before enabling it. A matching filename filter cannot find every secret in arbitrary text or attachments.

### Isolated verification modes

- Plain Windows and an unconfigured Linux server retain their existing execution policy. A standalone Linux fixture can enable the one-step provider queue with `OPENBOT_MAX_CONCURRENT_TURNS=1`. This mode has no laptop routing.
- A dedicated Linux fixture can additionally set `OPENBOT_ALWAYS_ON=1` and `OPENBOT_PRIMARY_DEVICE_ID` to exercise laptop presence checks. Set `OPENBOT_PRIMARY_WORKER_KEY` to the synthetic worker's public key to exercise the signed worker endpoint. Use a synthetic peer in tests. The initial disconnect interval is two minutes. An unavailable or unhealthy Tailscale status blocks new provider starts.
- `OPENBOT_LIGHTWEIGHT=1` enables the lightweight Linux profile. `OPENBOT_ENGINE_MEMORY=1` separately enables memory admission. The proposed 320 MiB engine estimate and 192 MiB reserve remain trial settings.
- An owner may allow AGY in Settings. A summary requires a second, explicit confirmation from the saved message menu. The server checks the current message revision and access before it starts. Keep AGY disabled on a real workspace until the remaining integration and qualification work is complete.
- To exercise the paired API with temporary homes, fake engines and no external service credentials, run `pnpm exec vitest run --maxWorkers=1 server/execution/ server/agy/ electron/own-home-always-on.e2e.test.mjs` on Linux. Follow [the fixture guide](../verification/README.md) for a chat check. The AGY and provisioning guides above describe independent checks.

### Local verification for 0.1.161

These checks use synthetic identities, temporary homes and fake provider processes. Test groups overlap.

| Check | Evidence | What still needs hardware |
| --- | --- | --- |
| Conversation and laptop placement | The [chat fixture](../verification/chat-turns.md) settled with the fake provider's answer. The [paired worker test](../../server/execution/laptop.e2e.test.ts) rejects missing sessions, duplicate acceptance and late duplicate replies. The [worker tests](../../server/execution/worker.test.ts) exercise lock, concurrent requests, time limits, lost contact and failed cleanup. | Observe an actual Windows worker over Tailscale during sleep, lock, resume and provider sign-out. |
| Computer ownership | [Preparation](../../server/execution/preparation.test.ts) and [provider](../../server/execution/provider.test.ts) tests bind access to the active thread, including when another thread uses a parked approval's slot. | Verify human takeover and browser isolation on the shared VPS. |
| Migration | [Restart tests](../verification/own-home.md) disconnect the laptop after freeze and again at switch. They check that the old scheduler stays frozen and transferred routines stay disabled. | Rehearse recovery and rollback with separate, disposable Windows and Linux workspaces. |
| Provisioning and packaging | The Python and Electron fixtures verify alias selection, pinned hosts, failure recovery and enrollment. The packaged server starts without a dependency tree. The [AGY sandbox tests](../../server/agy/README.md#offline-tests) exchange and verify multipart content with a fake CLI. | Verify the actual Windows installer, both 1 GB hosts, the official AGY login, service isolation and peak memory. |
| Android | [Companion checks](../../android/README.md) cover schedule confirmation, changes to room membership, cancellation, draft protection and uncertain delivery. | Test a real phone, including background notifications and reconnect. |
