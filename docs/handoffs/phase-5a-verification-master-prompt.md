# OpenBot final master resume prompt after Phase 5a verification checkpoint

> **Archived 0.1.145 checkpoint.** Use the [current handoff](../../handoff.txt)
> and [working agreement](../../inference.txt) for the release branch, restrictions
> and verification steps. The assignments, commands and approvals below applied
> only to this checkpoint.

Checkpoint date: 3 December 2026, Asia/Kolkata. Written by the requested handoff sub-agent after the parent reported Phase 5a pushed. This is the final continuation prompt for the present executor. It supersedes earlier phase prompts for current progress; preserve them as historical evidence and prefer any genuinely newer checkpoint. All independently testable recovered implementation and fixture corrections are published. Full native activation, native packaging, complete test-suite success and release readiness remain blocked.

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
| Published Phase 5a verification checkpoint | `1e1fd280e63ec1ad58ef90dec0fc9fc24c9862b0` |
| Phase 5a parent | `40e48771251bbdafbb0462680be17a359d1048ed` |
| Phase 5a tree | `9ab2c96bba8eb5019037717a4fcccd84eee26274` |
| Phase 5a commit message | `test: align typed fixtures and record dual-browser verification limits` |
| Original equivalent local Phase 5a commit | `b3c138b8` before connected publication |
| Package version | `0.1.144`, unchanged |

Find the actual worktree if paths relocate; historical `/workspaces/OpenBot` is not the current path. Inspect branch/status/HEAD/remote head before writing and preserve pending edits. The parent reported successful Phase 5a remote ref update to `1e1fd280e63ec1ad58ef90dec0fc9fc24c9862b0`, with exact tree `9ab2c96bba8eb5019037717a4fcccd84eee26274`. The parent subsequently confirmed local HEAD aligned to that exact published SHA/tree. Recheck actual status before further git changes. This final master prompt is written after that push and will be included, together with final status/index amendments to `current.txt` and `imp_update.txt`, in a final documentation-only publication commit; the latest release ref may therefore be one later commit with identical runtime/test code. Inspect the actual current ref. That final document-save commit is not another implementation phase and does not require recursively generating another handoff. Do not hard-reset pending files.

Shell `git push` lacks write credentials (`could not read Username for 'https://github.com'`). Publications use the connected GitHub create-tree/create-commit/update-ref route, preserving exact tree identity and expected remote head, without forcing away concurrent work. The configured fetch refspec tracks only the frozen installer branch: use an explicit release destination ref, e.g. `git fetch origin refs/heads/release/0.1.145:refs/remotes/origin/release/0.1.145`, instead of assuming a plain fetch updated the release tracking ref.

The Phase 2a API create-commit action initially received an automatic approval-review rejection because the destination repository was not yet verified from session evidence. The parent recovered the user's explicit repository URL `https://github.com/TrashCan-Design/OpenBot/tree/codex/windows-installer` from the 2 December 2026 16:02:41 UTC instruction, verified connected `get_repo` reported admin/push permission and the exact release branch head `acbb6569…`, then the retry was approved. This is resolved; the current user instruction authorizes further tested phase pushes to this same repository's `release/0.1.145`. Do not create a new approval loop or publish to the frozen installer branch named in that historical URL.

## Mandatory source reading and instruction precedence

Read `AGENTS.md`, newest `current.txt`, `imp_update.txt`, `docs/upstream-sync.md`, `docs/verification/README.md`, the authoritative evidence report `docs/verification/dual-browser-foundation-2026-12-03.md`, and newest `docs/handoffs/` prompts. Read more specific instructions for edited paths. `imp_update.txt` defines the frozen contracts and includes the audit amendments; historical executable snippets in `integrate.txt`/`fast.txt`/older audits cannot override it. Earlier prompts are committed at:

- `docs/handoffs/phase-0-security-master-prompt.md`
- `docs/handoffs/phase-1a-vps-preview-master-prompt.md`
- `docs/handoffs/phase-2a-browser-foundation-master-prompt.md`
- `docs/handoffs/phase-4a-shutdown-master-prompt.md`

All four preceding prompts and the authoritative evidence report are committed by Phase 5a. Read this final prompt for the latest state; earlier prompts intentionally describe their historical pending work.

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

### Phase 5a: final verification checkpoint, with release gate still open

Published the four inherited test-only fixture type corrections, the authoritative evidence report `docs/verification/dual-browser-foundation-2026-12-03.md`, updated `current.txt`, and the Phase 2a/4a master prompts. Corrections preserve assertions: ACP custom integration map shape, void memory-stop callback, `RoutineSchedule` input annotation and explicit pairing-failure discriminant narrowing. Their four suites passed 502 tests.

The verification report records the full actual check matrix, unchanged-baseline blob evidence, exact isolated fixture commands/results, remaining blockers and rerun commands. Phase 5a is a completed verification checkpoint, not closure of the roadmap's Phase 5 release gate. There is no pending recovered runtime implementation or test-typing change after this publication. This final master prompt's documentation-only publication may be the sole additional commit afterward.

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
| Four inherited test-typing correction suites | Passed 4 files/502 tests; corrections published in Phase 5a |
| Isolated CLI fixture | Launch, doctor and bots passed; foreground launcher SIGINT cleanup exited 0 |
| Isolated fake turn | Failed `provider_error`: permission broker cannot bind a Unix socket in this executor |
| Full `pnpm test` | Incomplete, interrupted exact owned session after confirmed Unix-socket EPERM and multiple failures; exit130; **not passed** |
| Native/container/Windows/Android qualification | Blocked/unqualified |

The parent interrupted the owned full-test session (session1956 at that time) after confirmed executor socket restrictions and multiple suite failures, without security workaround, assertion weakening or skipping failures to manufacture success. Its log is `/tmp/openbot-full-test.log`. That process is not an ongoing successful verification to wait on; inspect preserved output for exact details. Do not label every observed failing test environmental without evidence for its specific cause, and do not claim the full chain completed.

The isolated fake-turn server evidence log is `/tmp/openmausbot-verification-evidence/server-1796247211879-6.log`. Launch/doctor/bots success proves the supported fixture path can start and answer; fake-turn execution remains blocked by Unix socket bind EPERM. Do not weaken the permission broker or verification isolation to bypass the executor policy. Scratch logs may disappear; record their meaningful outcomes in durable project verification notes.

The two full Electron node failures are baseline, unchanged causes: cloud-home marker tests expect removed `rememberCloudHome`, already absent at `e6145dcb0`; use-my-mac tests select a tempdir that the unchanged path policy rejects as `HOME_OR_ROOT`. Keep both failures explicit. Fixing these unrelated baseline failures is not implicit authorization to enable hosted Cloud or weaken safe path checks.

The known file-size ratchet still fails five untouched baseline files: `server/container-computer.ts`, `server/drivers/acp/core.ts`, `server/drivers/openai-chat.ts`, `server/routines.ts`, `shared/wire.ts`. Parent proof `git diff --exit-code e6145dcb0 -- <those five paths>` was clean. No limit was raised. Preserve the failure report and baseline proof rather than calling the overall ratchet green.

## Final workspace and outstanding gate state

All approved recovered guarded implementation, independent preview/shutdown work and four assertion-preserving typing corrections have been published. At the writer's read-only snapshot before API/local alignment, `git status --short` was clean. The only planned subsequent changes are this final prompt and final status/index amendments to `current.txt` and `imp_update.txt`, to be committed in a documentation-only publication. No runtime/test-code changes remain pending. The parent confirmed frozen-path diffs to baseline were clean; final remote frozen-head verification was in progress. Always verify actual current status/branch rather than assuming that historical snapshot persists.

No further native implementation, activation, staging, image-layer bump, packaging or release is eligible in this executor under the frozen prerequisite contract. Required Docker/Podman/socket, Obscura/Qutebrowser and real Qt/container facilities, ADB/Xvfb, actual Windows and Android runners/devices are missing; legitimate Unix-domain socket binding for permission-broker workflows is restricted. The full suite also has other not-individually-diagnosed failures. Do not bypass these gates to satisfy a “continue” instruction. Do not ask the user to repeat implementation/push authorization already given: resume when actual prerequisites become available, keeping the same branch/workflow.

Outstanding work belongs in a capable next executor: full-suite failure triage with legitimate sockets, reviewed exact native archive/executable verification, actual hardened container/provider/hydration/egress qualification, complete install/package manifests and platform/live auth/viewer/mobile tests. Guarded libraries and metadata are not substitutes for that evidence.

## Exact baseline and isolated-environment evidence to preserve

The authoritative report records byte-identical baseline source blobs:

| Path | Current lines / cap | Blob at `e6145dcb0` and current |
| --- | --- | --- |
| `server/container-computer.ts` | 1273 / 1225 | `6ef5990ef454d634752da00355b9bd66d5659b29` |
| `server/drivers/acp/core.ts` | 1767 / 1755 | `18fe35ab6b88cca816590f63326be172f00764a7` |
| `server/drivers/openai-chat.ts` | 1019 / unlisted 1000 threshold | `e13f9dbda889d62c4d1eb489aae208cf04a29ca1` |
| `server/routines.ts` | 1573 / 1570 | `8454e2d9367177bc510dbf85ed915a9e109f9492` |
| `shared/wire.ts` | 1013 / unlisted 1000 threshold | `b928779ff89a0f82fd10495b2c80e441097c8f07` |

The full Electron node suite's two failures remain visible:

- `electron/cloud-home.node-test.mjs`, `main lists the machine from verified states only, and connects without a dialog`: stale slicing fixture expects `function rememberCloudHome(`, already absent at baseline. No hosted-account behavior was restored.
- `electron/use-my-mac.node-test.mjs`, `lends Chrome only in a grant that says so, and tells only a Cloud that takes it`: unchanged fixture shares `tmpdir()` and receives unchanged `HOME_OR_ROOT` refusal. Both test and `electron/computer-sharing.mjs` are byte-identical to baseline. Do not weaken this refusal.

The successful fixture used printed URL `http://127.0.0.1:20446`, synthetic Fixture Starter bot, no doctor health problems except expected unavailable-browser warning, and log `/tmp/openmausbot-verification-evidence/server-1796247019444-6.log`. A separate one-shot fake turn at printed `http://127.0.0.1:21803`, bot `a7560a86-635c-4a16-9533-abd19d7322cb`, turn `4f8e27c5-74c2-4126-a6f1-4c06ced5a8d1`, failed `provider_error` because `claude: permission broker could not bind a local socket`; its log was `/tmp/openmausbot-verification-evidence/server-1796247211879-6.log`. Neither failed mutation was replayed. Exact launchers received SIGINT and exited 0.

These URLs/logs are dated execution evidence, not persistent endpoints. New work must launch a new isolated fixture and use its new printed URL. Separate tool executions had isolated loopback namespaces: the successful CLI checks were orchestrated alongside their foreground launcher in the same execution. A cross-execution connection failure is not automatically an application defect. Scratch logs may disappear; the committed report preserves their meaningful outcomes.

Counts in the check matrix overlap, including 54 host tests within the 399 foundation tests. Do not sum them into a fabricated unique-test total. Separately successful broker/Electron subsets/packaged-server stages do not make the interrupted complete `pnpm test` chain pass.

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
2. Retire/export/close the old backend with `retireForEngineSwitch(session, nextSpec, current?)`, carrying the live validator into nested close/export callbacks.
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

## Ordered instructions for the next AI/executor

1. **Recover and verify state.** Locate the actual repository/worktree, read the mandatory documents and newest handoff, inspect status/branch/log/remote head and preserve any new user work. Confirm the five published phase SHAs and final documentation-only descendant, if present. Align local/API commits only after exact-tree comparison and without hard-resetting pending work. Do not redo already published phases.
2. **Preserve authorization and frozen scope.** Continue approved implementation and test/push workflow on `TrashCan-Design/OpenBot`, `release/0.1.145` without asking for repeated approval. Keep `main`, `codex/windows-installer`, `.github/workflows/package-win.yml`, version 0.1.144, application IDs and upstream deferral intact. A capable environment is a technical prerequisite, not a new approval to change protected scope.
3. **Establish executor capabilities first.** Verify legitimate Unix-domain sockets for the permission broker; Docker/Podman with working socket and disposable managed containers; exact native binaries/Qt/display; Windows runner and Android emulator/device when needed. Do not change application security to compensate for denied facilities. If a capability remains absent, record the exact blocker and do only independent eligible work. Do not repeatedly retry known blocked live operations or create fake ready providers.
4. **Reproduce and triage the complete checks in a legitimate socket-capable executor.** Use the committed report's commands. Diagnose failures individually: some are proven baseline, some have confirmed socket causes, and other broad-suite failures remain unclassified. Preserve assertions/ratchets and do not blanket-label every failure environmental. Known baseline fixture failures may need a separately appropriate correction within allowed scope; they do not authorize restoring hosted behavior or relaxing safe-path policy.

   ```sh
   NODE_OPTIONS=--max-old-space-size=4096 pnpm typecheck
   pnpm lint
   pnpm i18n:check
   pnpm check:electron
   pnpm exec vitest run server/bot-box/env.test.ts server/credential-env.test.ts server/browser-dual-routing.test.ts server/browser-engine-transition.test.ts server/browser/auth-vault.test.ts server/host/dual-browser.test.ts server/host/browser.test.ts server/browser-engine.test.ts server/browser-runtime.test.ts server/browser/engines.test.ts server/browser-lifecycle-cleanup.test.ts server/qutebrowser-lifecycle.test.ts server/host/shutdown-exit.test.ts server/routes/desktop-viewer.test.ts scripts/testing/index-route-ratchet.test.ts
   pnpm exec vitest run server/vps-computer.test.ts server/container-computer.test.ts
   pnpm exec vitest run server/drivers/acp/acp.test.ts server/engine-memory.test.ts server/routines.test.ts server/sessions.test.ts
   node --test electron/utility-server-stop.node-test.mjs
   pnpm exec vitest run server/system-prompt.test.ts
   pnpm test
   ```

   Use complete exit statuses and logs. `pnpm test` chains Vitest, broker, Electron and packaged-server stages; failing/interrupting an earlier stage leaves the chain incomplete. Reuse prior evidence when exact code/facilities are unchanged, and rerun appropriately after real changes.
5. **Pass native prerequisite verification before activation code.** Obtain reviewed exact Obscura v0.2.6+ archive sizes/SHA-256, extracted `obscura`/`obscura-worker` executable identities/layout/licenses and actual CLI/CDP behavior. Verify native safe cookie/storage injection first, or the strict restricted hydration capability with actual isolated-world localStorage. Prove egress enforcement and real Qutebrowser/PyQt6-WebEngine startup under hardened `trycua/xfce-cua`. Metadata and unit mocks cannot establish these behaviors. Stop affected work if any required proof is missing; no placeholder pins or policy widening.
6. **Implement/qualify the real provider and container paths only after that gate.** Use the frozen `DualBrowserProvider` contract and exact pure-resolve -> old retire/export/close -> prepare exact spec -> revalidate/connect/dispatch order. Keep ownership/generation through every await and nested export/close. Bind identities to actual bot/container/backend. Container provisioning remains inline Dockerfile RUN, layer 7 -> 8, no COPY, `DISPLAY=:1`, hardened capabilities, persistent validated/hashed bot profiles, ephemeral **guest** loopback CDP ports and authenticated docker-exec/SSH stdio tunnels without public listeners. Preserve shared VM/VPS ownership and no automatic uncertain replay.
7. **Integrate exact install/package paths.** Implement verified `install_obscura` and update behavior preserving flock/trap/FD hygiene; host-only installation does not put a binary inside a container. Extend bundle specs, staging, after-pack, packaged-server and manifest/license smoke verification together. All native binaries remain build/install-time SHA-pinned. No runtime self-updater, Windows vendor rebuild or frozen installer-workflow change is implied.
8. **Run real auth/lifecycle/viewer acceptance.** Verify actual Obscura/Qutebrowser startup/transition; three real infrastructure failures and delivered notice before pinned Chrome; no repeated uncertain mutation; AES Vault login/logout/storage deletion/restart/rehydration; egress refusal; human takeover/hydration/idle/close cancellation barriers; PID/profile-safe shutdown and SQLite WAL behavior. Use disposable fixtures only. Verify old v1 SSE separately from Chrome-only v2/file features, and authenticated HTTPS noVNC Companion/Android joins with bearer/Origin ownership rules. Require appropriate Windows/Android runners/devices for their claims.
9. **Use the supported isolated control surface correctly.** Read `docs/verification/README.md`, launch foreground `node --experimental-strip-types scripts/control-omb.ts launch`, inspect supported flags and use the printed loopback URL explicitly for doctor/bots/run/control operations. Orchestrate client checks in the same execution when loopback namespaces are isolated. Temporary data/home/fake engine only; keep action/result JSON and log path; Ctrl-C the exact foreground launcher. Never mutate live app state, `~/.openbot`, real accounts or profiles.
10. **Publish phase by phase and write handoffs.** For each newly completed coherent phase, run appropriate checks, inspect staged scope/diff, publish only to the authorized branch, verify expected remote head/exact tree, then have a sub-agent write the complete fresh master resume prompt. State exact commits, passed/failed checks, implementation/verification scope, blockers and ordered next steps. Avoid turning documentation-only delivery commits into an infinite new-phase/handoff loop.
11. **Keep the release gate open until proven.** Package stays 0.1.144 until full native/runtime/auth/egress/viewer/mobile/platform and complete applicable test evidence satisfy the earlier release-readiness instruction, or the user explicitly supplies a new version directive. Do not release, merge frozen branches or claim all roadmap phases complete from this checkpoint.

## Final reporting standard

Give the exact phase branch/SHAs, concrete outcomes, meaningful test evidence and practical limits, plus the requested master prompt file. Separate implemented, focused-unit-verified, integration-verified and externally blocked. The user expects autonomous progress and no repeated permission requests, but authorizes no native prerequisite bypass, security weakening or unfounded readiness claim. The present executor has completed its eligible independent work; the next useful work requires the capabilities and ordered gates above.
