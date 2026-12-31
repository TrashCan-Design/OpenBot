# OpenBot master resume prompt after Phase 4a graceful shutdown publication

> **Archived 0.1.145 checkpoint.** Use the [current handoff](../../handoff.txt)
> and [working agreement](../../inference.txt) for the release branch, restrictions
> and verification steps. The assignments, commands and approvals below applied
> only to this checkpoint.

Checkpoint date: 3 December 2026, Asia/Kolkata. Written by the requested handoff sub-agent after the parent reported Phase 4a tested and pushed. This checkpoint supersedes earlier handoffs for current progress; preserve them as history. Read any later handoff first. Independent graceful Electron shutdown and conditional browser guidance are now published; native Dual-Engine activation, packaging and release readiness remain blocked.

## Mission and latest user instruction



Continue OpenBot's approved Dual-Engine implementation and verification from the existing work. Complete independent authorized work without asking again for permission already granted. The user explicitly changed the publication workflow:

> After completion and testing of each phase push the code to release/0.1.145 branch which is the latest one unless specifically said previously to up the version. After pushing give a complete detailed master prompt that can allow any other AI to easily resume from where left with proper steps and instructions that I give, do this for each of the phase. Do not stop, go ahead continue as per instructions of previous prompt. For the said master prompt create a sub agent that will write it once phase is done.

Therefore finish a coherent phase, run its required checks, publish it to `release/0.1.145`, then ask the handoff sub-agent to create the next detailed resume prompt. This instruction supersedes historical “no commit or push authorized” wording. It does not authorize a release cut, changes to frozen branches/workflows, or bypassing native prerequisites. Do not bump `package.json` yet: it remains `0.1.144`; the earlier release readiness gate controls the eventual `0.1.145` bump.

## Repository and exact publication state

| Item | Checkpoint |
| --- | --- |
| Repository | `TrashCan-Design/OpenBot` |
| Current release worktree | `/workspace/scratch/be515d501f66/OpenBot-release-0.1.145` |
| Frozen other worktree | `/workspace/scratch/be515d501f66/OpenBot`, branch `codex/windows-installer` |
| Authorized publication branch | `release/0.1.145` |
| Original implementation baseline | `e6145dcb0d2832d3ffbb69b28f07aaff03ba7c1f` |
| Published Phase 0 | `6fddbe03d35a40db50f4435c6dfb395fcc4a217d` |
| Published Phase 1a | `acbb6569ddb3ab36b48848662d3bc8ecc6de9744` |
| Published Phase 2a | `8b88f0f7f85e98d963989c485e73309e93856693` |
| Phase 2a parent | `acbb6569ddb3ab36b48848662d3bc8ecc6de9744` |
| Phase 2a tree | `18dd8747ef1dafd4cce8b1a2a0efd76c05238ec1` |
| Phase 2a commit message | `feat(browser): add guarded dual-engine authentication and lifecycle foundations` |
| Published Phase 4a | `40e48771251bbdafbb0462680be17a359d1048ed` |
| Phase 4a parent | `8b88f0f7f85e98d963989c485e73309e93856693` |
| Phase 4a tree | `8aeda4d696870b3a8e5c5311576931ace1921e30` |
| Phase 4a commit message | `fix(electron): request graceful utility shutdown before force termination` |
| Original equivalent local Phase 4a commit | `80f80fcd` before connected publication |
| Package version | `0.1.144`, unchanged |

Find the actual worktree if paths relocate; historical `/workspaces/OpenBot` is not the current path. Inspect branch/status/HEAD/remote head before writing and preserve pending edits. The parent reported Phase 4a remote ref update success and is fetching its explicit destination ref, verifying exact tree `8aeda4d696870b3a8e5c5311576931ace1921e30` and softly aligning the equivalent local commit with published `40e48771251bbdafbb0462680be17a359d1048ed`. Verify final alignment before further git changes. Do not hard-reset pending files.

Shell `git push` lacks write credentials (`could not read Username for 'https://github.com'`). Publications use the connected GitHub create-tree/create-commit/update-ref route, preserving exact tree identity and expected remote head, without forcing away concurrent work. The configured fetch refspec tracks only the frozen installer branch: use an explicit release destination ref, e.g. `git fetch origin refs/heads/release/0.1.145:refs/remotes/origin/release/0.1.145`, instead of assuming a plain fetch updated the release tracking ref.

The Phase 2a API create-commit action initially received an automatic approval-review rejection because the destination repository was not yet verified from session evidence. The parent recovered the user's explicit repository URL `https://github.com/TrashCan-Design/OpenBot/tree/codex/windows-installer` from the 2 December 2026 16:02:41 UTC instruction, verified connected `get_repo` reported admin/push permission and the exact release branch head `acbb6569…`, then the retry was approved. This is resolved; the current user instruction authorizes further tested phase pushes to this same repository's `release/0.1.145`. Do not create a new approval loop or publish to the frozen installer branch named in that historical URL.

## Mandatory source reading and instruction precedence

Read `AGENTS.md`, newest `current.txt`, `imp_update.txt`, `docs/upstream-sync.md`, `docs/verification/README.md`, and newest `docs/handoffs/` prompts. Read more specific instructions for edited paths. `imp_update.txt` defines the frozen contracts and includes the audit amendments; historical executable snippets in `integrate.txt`/`fast.txt`/older audits cannot override it. Earlier prompts are committed at:

- `docs/handoffs/phase-0-security-master-prompt.md`
- `docs/handoffs/phase-1a-vps-preview-master-prompt.md`
- `docs/handoffs/phase-2a-browser-foundation-master-prompt.md` (written after Phase 2a; may be awaiting inclusion in the final verification publication)

The user explicitly deferred OpenMausBot upstream inspection/synchronization. Do not fetch, inspect, merge or port upstream, despite the routine daily-sync wording in AGENTS. Historical sync-record reading is permitted. The latest per-phase push authorization supersedes historical no-commit/no-push statements, but does not override the version/release/native prerequisites or frozen branch/workflow restrictions.

## Published phases and precise scope

### Phase 0: credential-boundary hardening

Environment inheritance now deliberately allowlists OpenBot capabilities instead of blanket OPENBOT_/OPENMAUSBOT_ prefix propagation; refuses host/control-plane/OPENBOT_CLOUD_ secrets and case variants; preserves vouched instance company-key behavior; strips workspace credential aliases case-insensitively. Published env/credential sources/tests and frozen docs. Focused security tests passed 2 files/16 tests, with focused lint/diff checks. This does not qualify native browsers.

### Phase 1a: independent VPS preview parity

VPS screenshot transfer reuses container `SCREENSHOT_TRANSFER`: maximum 1280x720 JPEG quality75 without upscaling, `jpeg:` marker removed before decode/return, complete-image validation and PNG fallback preserved. Existing tunnel helpers moved to `server/vps-tunnel.ts` while preserving public exports and loopback SSH/noVNC constraints. Container/VPS tests plus index-route ratchet passed 3 files/149 tests. Full native Phase 1 is not complete.

### Phase 2a: guarded browser authentication/routing/lifecycle foundations

Published 29 files including current/frozen docs, Phase 1a handoff, sources and meaningful tests. Major paths:

| Area | Published paths |
| --- | --- |
| Routing/config | `server/browser-dual-routing.ts` and test, `server/browser-engine.ts` and test, `server/browser/config.ts` |
| Runtime/transition | `server/browser-engine-transition.ts` and test, `server/browser-runtime.ts` and test, `server/browser-runtime-env.ts`, `server/browser/engines.ts` and test |
| Auth Vault | `server/browser/auth-vault.ts`, `server/browser/auth-vault.test.ts` |
| Host integration | `server/host/dual-browser.ts` and test, `server/host/browser.ts` and test, `server/index.ts` |
| Lifecycle/shutdown | `server/browser-lifecycle-cleanup.ts`, `server/qutebrowser-lifecycle.ts` and test, `server/host/shutdown-exit.ts` and test |
| Authorized viewer tracking | `server/routes/desktop-viewer.ts` and test |
| Records | `current.txt`, `imp_update.txt`, Phase 1a master prompt |

The code provides encrypted transactional auth state, a restricted hydration capability separated from raw Qutebrowser CDP export, pinned thread routing and real failure accounting, safe serialized engine retirement, process/profile-verified Linux shutdown helpers, and host/internal-MCP/viewer/turn/shutdown integration seams. It does not install or activate a native provider. The feature remains opt-in and fails closed when native prerequisites are unavailable.

`browser-runtime-env.ts` extracts environment helpers to keep `browser-runtime.ts` at 996 lines, below its 1000-line cap. No ratchet thresholds or correctness assertions were changed.

### Phase 4a: independent graceful Electron stop and conditional browser guidance

Published only five coherent files: `current.txt`, `electron/main.mjs`, `electron/utility-server-stop.mjs`, `electron/utility-server-stop.node-test.mjs`, and `server/system-prompt.ts`.

`stopUtilityServer` now delegates to `stopUtilityServerProcess` with the existing tracked exit promise. The helper first posts `{type: "openbot:graceful-shutdown"}` through the private utility-child channel; the server receive handler was already published in Phase 2a. It awaits real child exit for up to 9,500 ms before attempting asynchronous Windows `taskkill /T /F`, with a 2,000 ms timeout per command attempt. It only falls back to `proc.kill()` when the process has not exited, and bounds the final exit wait. A child that never exits returns false rather than waiting indefinitely. This removes the old immediate synchronous force-kill ordering while preserving failure reporting.

Three focused node regressions passed: private graceful message/exit occurs before any Windows kill; Windows tree kill waits through the grace window; a never-exiting process is reported as failed with a bounded wait. These are unit regressions with platform injection/timers, not evidence from an actual Windows packaged utility process.

`SANDBOX_DESKTOP_INPUT` guidance is conditional on a verified runtime: Obscura for autonomous reading, Qutebrowser for visible interaction, `:hint all` and visible two-letter badges through foreground CUA when necessary, Chrome only explicitly or after three infrastructure failures plus user-visible notice, and never replay uncertain mutations. It does not enable the missing native provider or replace existing Firefox/CUA instructions for named tasks. The system-prompt suite passed 46/46; Electron module/syntax check passed 344 modules.

Phase 4a does not satisfy blocked native packaging Phase 3 or change version/application IDs/frozen installer workflow.

## Audit corrections completed and independently checked

The parent reports all following audited corrections complete, with no remaining blocker in the re-audit of these corrections. Do not repeat older handoffs' “fix underway” descriptions as current defects:

1. Missing provider: fail before routing/state mutation, notice, retirement or startup; explicit operator/user Chrome remains allowed. No synthetic three-throw readiness loop.
2. Retirement cancellation: carry a live-generation/current callback into retirement, listener export and repeated close/export. Separate the admission-barrier/busy condition so the transition does not reject its own barrier; stale ownership aborts before destructive next work.
3. Queued hydration: capture the expected active browser, lock the session, then revalidate caller generation and exact context; protect native hydration with runtime exclusive lane/action ownership **inside** that session lock. Stale or rebound context cannot receive secrets.
4. Viewer/control export: export the actual bot's secondary/group contexts with a thread visibility predicate derived from the authorized viewer, rather than exporting only the bot's primary thread. Recheck authorization/context under the session lock.
5. SQLite tooling: distinguish absent Cookies database from missing `sqlite3` executable; missing checkpoint tooling must surface as a failure while cleanup only signals the verified process tree.

The auditor's real host regressions passed 54/54. The final phase suite passed 15 files/399 tests. The phase implements guarded libraries and seams; independent re-audit plus mocks do not establish actual native/browser/mobile readiness.

## Verification evidence and material limits

| Check | Actual outcome |
| --- | --- |
| Phase 2a final focused suite | Passed 15 files/399 tests |
| Independent real host regressions | Passed 54/54; re-audit found no remaining blocker in corrected items |
| Typecheck | Passed with `NODE_OPTIONS=--max-old-space-size=4096` |
| Full lint | Passed |
| i18n check | Passed; existing 16-language catalog |
| Electron syntax/module check | Passed |
| Broker suite | Passed 102/102 |
| Packaged-server build/smoke | Passed |
| Full Electron node suite | 1512 passed, 12 skipped, 2 failed in unchanged baseline tests/causes |
| Phase 4a graceful-stop node regressions | Passed 3/3 |
| Phase 4a system-prompt suite | Passed 46/46 |
| Phase 4a Electron syntax/module check | Passed 344 modules |
| Four inherited test-typing correction suites | Passed 502 tests; those edits remain pending separate verification publication |
| Isolated CLI fixture | Launch, doctor and bots passed; foreground launcher SIGINT cleanup exited 0 |
| Isolated fake turn | Failed `provider_error`: permission broker cannot bind a Unix socket in this executor |
| Full `pnpm test` | Incomplete, interrupted exact owned session after confirmed Unix-socket EPERM and multiple failures; exit130; **not passed** |
| Native/container/Windows/Android qualification | Blocked/unqualified |

The parent interrupted the owned full-test session (session1956 at that time) after confirmed executor socket restrictions and multiple suite failures, without security workaround, assertion weakening or skipping failures to manufacture success. Its log is `/tmp/openbot-full-test.log`. That process is not an ongoing successful verification to wait on; inspect preserved output for exact details. Do not label every observed failing test environmental without evidence for its specific cause, and do not claim the full chain completed.

The isolated fake-turn server evidence log is `/tmp/openmausbot-verification-evidence/server-1796247211879-6.log`. Launch/doctor/bots success proves the supported fixture path can start and answer; fake-turn execution remains blocked by Unix socket bind EPERM. Do not weaken the permission broker or verification isolation to bypass the executor policy. Scratch logs may disappear; record their meaningful outcomes in durable project verification notes.

The two full Electron node failures are baseline, unchanged causes: cloud-home marker tests expect removed `rememberCloudHome`, already absent at `e6145dcb0`; use-my-mac tests select a tempdir that the unchanged path policy rejects as `HOME_OR_ROOT`. Keep both failures explicit. Fixing these unrelated baseline failures is not implicit authorization to enable hosted Cloud or weaken safe path checks.

The known file-size ratchet still fails five untouched baseline files: `server/container-computer.ts`, `server/drivers/acp/core.ts`, `server/drivers/openai-chat.ts`, `server/routines.ts`, `shared/wire.ts`. Parent proof `git diff --exit-code e6145dcb0 -- <those five paths>` was clean. No limit was raised. Preserve the failure report and baseline proof rather than calling the overall ratchet green.

## Remaining work after Phase 4a

No pending runtime implementation remains from the recovered approved guarded-foundation/Electron scope. The parent will publish a Phase 5a verification checkpoint and report, including the requested handoff files and four inherited assertion-preserving test typing corrections, after final review/checks.

Pending implementation/test paths observed after Phase 4a:

- `server/drivers/acp/acp.test.ts`: correct custom integration fixture shape.
- `server/engine-memory.test.ts`: make the stopped callback return void rather than the array push result.
- `server/routines.test.ts`: annotate the helper's schedule parameter as `RoutineSchedule`.
- `server/sessions.test.ts`: explicitly narrow the failed pairing result before its status assertion.

Their targeted suites passed 502 tests. Review exact diffs before staging. Do not weaken assertions or mix in unrelated runtime changes merely to clear status. Post-push handoff files (`phase-2a` and this `phase-4a`) may still be untracked until that verification checkpoint includes them; preserve them.

Still externally blocked: real native provider/provisioning/image-layer8/install/staging/package activation, actual Obscura/Qutebrowser/Qt/auth/egress/container qualification, live Windows utility behavior, Companion/Android mobile qualification and release readiness. The full `pnpm test` interruption and real failures also prevent a fully green release claim. Do not reinterpret tested subphases as completion of the entire numbered roadmap.

Recheck `git status`, current docs and newer handoffs before action because parent work continues while this prompt is written. Do not repeat already-published work.

## Frozen behavior to preserve in remaining work



### Routing and ownership

- Backend types are `obscura`, `qutebrowser`, `chrome`. Default autonomous/read-only work chooses Obscura; GUI/auth/viewer demand escalates to Qutebrowser; escalation remains pinned for the thread, including internal MCP calls with empty prompt text.
- Explicit user “use chrome” and operator `OPENBOT_BROWSER_ENGINE=chrome` remain allowed and persist Chrome selection.
- A missing `DualBrowserProvider` is a prerequisite error **before** selection/state mutation, notice delivery, retirement or startup. Do not count a locally thrown “provider missing” error three times.
- An installed provider's actual bounded startup/readiness failures permit three safe attempts total. After the third infrastructure failure persist pinned Chrome, then await a user-visible notice before any Chrome spec/preparation/dispatch. A failed/missing notifier fails closed; logging is not notice delivery.
- Never automatically retry/replay a dispatched mutation after uncertain timeout/disconnection. Cancellation, takeover, refusal, selectors and HTTP 404 are not infrastructure failures. Count each real failure once; success resets the consecutive count.
- Thread state is bounded to 500 entries/24 hours, active transitions retain their state, and valid session IDs match `/^[A-Za-z0-9_.-]{1,96}$/`. Never use colon-suffixed session IDs; use `AGENT_BROWSER_NAMESPACE` for backend identity.

### Provider and transition order

`DualBrowserProvider` has `available`, `resolve`, `prepare`, `export`, `hydrate`, and `teardown`. `resolve(backend, context)` computes a `BrowserSpawnSpec` without starting/connecting the new backend; every bounded probe resource is closed before resolve returns/throws, with no retained port reservation. The required order, under serialized logical-session transition and live generation/resource claim, is:

1. Pure resolve/probes.
2. Retire/export/close the old backend with `retireForEngineSwitch`.
3. Only after successful retirement, `prepare(backend, context, plannedSpec)` starts/checks the exact planned backend and its required egress.
4. Recheck generation/claim, connect and dispatch the exact planned spec.

Failed old export/retirement preserves authentication and prevents next startup. Reject human ownership/takeover/release, active agent/human calls, held lane or uncertain actions. Recheck after awaits and place an admission barrier before destructive work. Preserve logical session IDs and the caller's existing `TurnResources` claim; that claim alone is not grounds to reject its safe transition. Forget old references, snapshots, tool lists, step frames and viewport state. The standard Chrome launcher must be skipped for both dual namespaces to avoid accidental Chrome startup.

### Vault/CDP boundaries

- AES-256-GCM, random 12-byte IV, validated 32-byte key, private directory/file modes, atomic replacement, unique `process.pid`/`randomUUID` temp names, and complete per-canonical-dataDir/botId read/crawl/merge/write serialization.
- Convert `browserEngineEncryptionKey(dataDir)` from hex with `Buffer.from(hex, "hex")`; it is not already raw key bytes. Missing files return null only for ENOENT; corruption/authentication/I/O errors throw.
- Raw export transport is Qutebrowser-only. The transport's third `send` argument must become top-level JSON-RPC `sessionId`, never a `Runtime.evaluate` params property.
- Restricted Obscura hydration allows only exact target-scoped cookie/user-agent operations and approved `Page.addScriptToEvaluateOnNewDocument` scripts in isolated world `openbot_auth_vault`. Never weaken `omb-cdp` policy, inject global Cookie headers, or pass raw export privileges into model-facing Obscura execution.
- Infer host-only using explicit flag, `__Host-` name, or dotless domain. Host-only matches exact hosts; domain cookies require label boundaries and non-public-suffix domains. Validate prefixes/security/path/protocol/expiry/SameSite/context; preserve session cookies. Verify name/domain/path tuples plus value/security after hydration; dropped required auth returns escalation.
- Reachable empty localStorage deletes stale stored state. Unreadable tabs are unknown, not logout. Merge tabs deterministically. Reject cross-bot path collisions and never log auth values/keys.
- Isolated-world storage injection remains a real-binary prerequisite, not something mocks prove.

### Lifecycle, host and viewer

- Idle export listeners are async and awaited before close; export failure prevents ordinary destructive close. Dual default TTL is 300,000 ms with validated bounded overrides; preserve explicit config precedence and legacy idle behavior. Sweep cadence is distinct from TTL.
- Verify process identity/profile before TERM; wait at most 3 seconds, checkpoint the verified Cookies SQLite WAL under the shutdown budget, then KILL only still-matching survivors. Never signal reused/exited PIDs, or send guest PIDs to host `process.kill`.
- Electron requests graceful shutdown through the private utility-child channel and waits up to 9,500 ms before bounded Windows `taskkill /T /F`; no unbounded synchronous taskkill. `proc.kill` alone does not prove JS cleanup ran.
- `browserIntegration`'s fifth options argument carries `threadId`/`promptText`. Direct/room setup passes actual text; internal browser MCP supplies its already-authorized thread without minting a new turn capability. Preserve `browser.session === internalCapability.browserSession`.
- Derive active desktop viewers from live authorized sockets and correct bot/target ownership. Export before actual authorized viewer-close/control-release/idle close/turn completion/shutdown. `/computer/viewer-close` and `/computer/control` exist; `/computer/leave` does not.
- Old `BrowserLive` provides v1 SSE. Chrome-only v2 streaming/file chooser/downloads do not become Qutebrowser-compatible merely by sharing routes. Android SSE and HTTPS noVNC `CloudDesktopSession` are distinct. Verify Companion relative join URL, bearer and Origin rules end to end; do not weaken authentication.

## Hard native/container prerequisites and blocked scope

At recovery this executor had no `docker`, `podman`/socket, `obscura`, `qutebrowser`, `adb`, or `Xvfb` on PATH. Recheck tool availability if the environment changes. Public release metadata alone is not proof of verified executable identities or native behavior.

Keep real native `DualBrowserProvider`, provisioning/image-layer 8, Obscura install/staging/packaging activation and native/mobile E2E blocked until exact reviewed Obscura v0.2.6+ archive sizes/SHA-256, extracted `obscura`/`obscura-worker` layout/licenses/CLI/CDP, restricted hydration, egress and Qutebrowser/Qt execution under hardened `trycua/xfce-cua` are genuinely verified. Never fabricate pins or make a fake “ready” provider. Guarded libraries and fail-closed seams can proceed independently. VPS JPEG parity is also independent.

After that native gate really passes, implement the prescribed container changes with inline Dockerfile RUNs, no COPY, layer `7` to `8`, `DISPLAY=:1`, `--cap-drop ALL --cap-add SETUID --cap-add SETGID`, persistent hashed/validated bot profiles, dynamic **guest-namespace** loopback CDP ports, and docker exec/SSH socat tunnels without publishing CDP. `c.qt.args` has no leading `--`; no-sandbox is container-only. Install/update use verified exact bytes and preserve flock/trap/FD hygiene. Packaging changes must extend manifest/license/staging/after-pack/smoke validation together. These are future gated tasks, not completed work.

## Prohibitions and compatibility requirements

Keep `main`, `codex/windows-installer` and `.github/workflows/package-win.yml` untouched. Do not merge release work into them. Never branch/merge from the similarly named upstream `release/v0.1.145` (`22dbe41a9`), upstream tag `v0.1.145` (`38c2c70a9`), or `v0.1.146` (`1bc4749aa`). This fork's release line descends from its own `release/0.1.144` (`d1769e311`). Use release names `release/0.1.x`.

Preserve OpenBot branding, legacy read fallbacks, `com.openmausbot.app` and `com.openmausbot.companion`, the 16-language catalog and CUA-only desktop control. No Boat/hosted Cloud/billing, Relay, hosted Admin connector, external guest meeting bots, ModelGo/Kiro, default managed Composio broker, SMTP sign-in, @devs telemetry, gcloud requirement or default-on analytics. No Ungoogled Chromium/Helium, Steel, browser-use, Playwright MCP, Chrome DevTools MCP, browserless, Lightpanda, sharp, Python asyncio Qutebrowser bridge, axstream/cliclick/robotjs/nut.js/xdotool/uinput or Wayland bypass. Keep Linux `--no-overlay`.

Do not edit `BATCH_RUNNERS = new Set(["run_steps", "run_script"])`; optional `browser_batch` and eval batching remain deferred. No `oneOf`/`anyOf`/`allOf`/`const`/`format` in MCP input schemas. Groq/Cerebras remain text-only. No runtime binary self-updaters, MinGW rusty_v8/dynamic runtime, unsigned publisherName, public Docker/VNC/CDP/harness listeners, `shell:true`, argv secrets, hardcoded Qutebrowser 9223, remote-allow-origins wildcard, or deletion of shared VPS/VM on one bot's recovery/deletion. Deferred `bugs1.txt` backlog and Windows vendor rebuild are outside scope. Do not raise ratchets, weaken assertions or suppress correctness lint to make checks pass.

## Ordered continuation steps

1. Locate the correct release worktree and read the newest instructions/contracts/checkpoints. Verify Phase 4a remote `40e48771251bbdafbb0462680be17a359d1048ed` and tree `8aeda4d696870b3a8e5c5311576931ace1921e30`, and finish any pending exact-tree local soft alignment without discarding the four test edits or handoff documents. Keep installer/main/package-win frozen, upstream deferred and package0.1.144 unchanged.
2. Review the four assertion-preserving test typing corrections above. Their targeted suites passed502 tests. If edits or new uncertainty warrant it, rerun only the relevant suites/checks; do not rerun the already-blocked full suite merely to obtain the same known Unix-socket restriction.
3. Prepare the Phase 5a verification record with each published commit, focused399-test guarded-foundation results,54host regressions,149preview tests,16security tests,3shutdown tests,46system-prompt tests,502typing-fixture tests, typecheck/lint/i18n/Electron checks,102broker tests and packaged-server smoke. Keep exact scope and timing: do not imply all independent totals form one full passing suite.
4. Include failure evidence honestly: full `pnpm test` incomplete/interrupted130 after confirmed Unix socket EPERM and other not-all-diagnosed failures; two unchanged baseline Electron failures; five untouched baseline file-size-ratchet violations; isolated fake-turn permission-broker failure; missing native/container/mobile facilities. Preserve baseline-diff proof and relevant durable log excerpts. Do not call every failure environmental without specific evidence, restore hosted Cloud, relax path protections, change ratchet limits or bypass socket security.
5. Run appropriate final static/diff checks after pending edits, e.g. `NODE_OPTIONS="--max-old-space-size=4096" pnpm typecheck`, `pnpm lint`, `pnpm i18n:check`, `pnpm check:electron`, and `git diff --check`, as needed after changes. Successful earlier checks can be reused when their exact tested code is unchanged. No need to manufacture a green complete suite.
6. Publish the reviewed verification record, four tested fixture corrections and accumulated handoff documents as a coherent checkpoint to `release/0.1.145`. Verify expected head/exact remote SHA/tree. Then have the handoff sub-agent write a final full resume prompt for that checkpoint, and deliver the phase master prompts. User authorization covers these phase commits/pushes without another approval loop.
7. If a later executor provides the required capabilities, resume blocked native Phase1/3 work from the prerequisite gate: independently verify exact reviewed Obscura v0.2.6+ archive hashes/sizes/executable identities/licenses; verify CLI/CDP/restricted isolated-world hydration/egress; run Qutebrowser+Qt in hardened xfce-cua. Only then provide a real native provider, layer8 provisioning, guest-loopback CDP tunnels, exact installation/staging/manifests/package validation. Never substitute metadata/mocks/placeholders for these prerequisites.
8. Follow `docs/verification/README.md` for real supported isolated workflows: foreground `node --experimental-strip-types scripts/control-omb.ts launch`, explicit printed URL for every control operation, temporary home/data/fake engines, meaningful action/result evidence, Ctrl-C exact launcher for cleanup. The current executor's fake-turn Unix socket EPERM must remain a blocker, not a reason to weaken permission brokering or use live user state.
9. Full release readiness further requires actual Obscura/Qutebrowser transitions, three real infrastructure attempts and visible notice before Chrome, Auth Vault login/logout/restart/rehydration, egress refusal, real Windows graceful utility behavior, authenticated v1 SSE and noVNC Companion/Android flows. Version stays0.1.144 until the earlier release gate is met or the user supplies a new explicit version instruction. No installer/main merge or package-win change is authorized.
10. For every next completed/tested phase, publish the exact release branch, verify it, have the sub-agent write the complete fresh master prompt and report progress. Separate implemented, unit-verified, integration-verified and externally blocked. Preserve historical checkpoints and avoid repeating completed work.

## Completion reporting standard

Lead with exact phase commits and concrete outcomes, then checks and practical limits. Give the requested handoff files. State explicitly that full native activation, complete suite success, packaged Windows/Android validation and release readiness remain unproven/blocked. Continue independent authorized work until exhausted; missing facilities block affected tasks, not unrelated approved work.
