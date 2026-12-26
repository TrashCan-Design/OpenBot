# OpenBot master resume prompt after Phase 1a VPS preview publication

> **Archived 0.1.145 checkpoint.** Use the [current handoff](../../handoff.txt)
> and [working agreement](../../inference.txt) for the release branch, restrictions
> and verification steps. The assignments, commands and approvals below applied
> only to this checkpoint.

Checkpoint date: 3 December 2026, Asia/Kolkata. Written by the requested handoff sub-agent after the parent reported Phase 1a pushed. This is the newest checkpoint at creation; read any later handoff first if it exists. This phase completes independent VPS screenshot parity only. Full native/container Phase 1 remains blocked.

## Mission and latest user instruction


Continue OpenBot's approved Dual-Engine implementation and verification from the existing work. Complete independent authorized work without asking again for permission already granted. The user explicitly changed the publication workflow:

> After completion and testing of each phase push the code to release/0.1.145 branch which is the latest one unless specifically said previously to up the version. After pushing give a complete detailed master prompt that can allow any other AI to easily resume from where left with proper steps and instructions that I give, do this for each of the phase. Do not stop, go ahead continue as per instructions of previous prompt. For the said master prompt create a sub agent that will write it once phase is done.

Therefore finish a coherent phase, run its required checks, publish it to `release/0.1.145`, then ask the handoff sub-agent to create the next detailed resume prompt. This instruction supersedes historical “no commit or push authorized” wording. It does not authorize a release cut, changes to frozen branches/workflows, or bypassing native prerequisites. Do not bump `package.json` yet: it remains `0.1.144`; the earlier release readiness gate controls the eventual `0.1.145` bump.

## Repository and published checkpoints

| Item | Exact checkpoint |
| --- | --- |
| Repository | `TrashCan-Design/OpenBot` |
| Current release worktree | `/workspace/scratch/be515d501f66/OpenBot-release-0.1.145` |
| Frozen other worktree | `/workspace/scratch/be515d501f66/OpenBot`, `codex/windows-installer` |
| Only authorized publication branch | `release/0.1.145` |
| Original implementation baseline | `e6145dcb0d2832d3ffbb69b28f07aaff03ba7c1f` |
| Phase 0 published commit | `6fddbe03d35a40db50f4435c6dfb395fcc4a217d` |
| Phase 1a published commit | `acbb6569ddb3ab36b48848662d3bc8ecc6de9744` |
| Phase 1a parent | `6fddbe03d35a40db50f4435c6dfb395fcc4a217d` |
| Phase 1a tree | `d4537d809bddab7e0a73e2e48f6d037def2648fa` |
| Phase 1a commit message | `fix(vps): align screenshot transfer with container previews` |
| Local original equivalent commit | `11ef8aaae09bdc184eb3a624875a89bcbe370615`, before connected publication |
| Package version | `0.1.144`, unchanged |

Paths can relocate. Find the correct release worktree instead of assuming historical `/workspaces/OpenBot`. Preserve inherited pending edits. The parent is fetching Phase 1a with an explicit destination ref, checking exact tree identity, then aligning the equivalent local commit with the published API commit using a soft reset; verify completion before further git changes. Do not hard-reset pending work.

Shell git writes could commit locally but `git push` lacked write credentials (`could not read Username for 'https://github.com'`). Both phases were published through connected GitHub create-tree/create-commit/update-ref calls with expected-head leases. Phase 1a ref update returned success. API commit identity differs from local metadata even though the exact tree matches. Verify SHA/tree and current branch before the next publication. The configured fetch refspec only tracks the frozen installer branch; plain `git fetch origin release/0.1.145` sets FETCH_HEAD without updating the release remote-tracking ref. Use an explicit destination ref, such as `git fetch origin refs/heads/release/0.1.145:refs/remotes/origin/release/0.1.145`, then inspect the result. Never force away remote work.

## Required source reading and instruction precedence

Read `AGENTS.md`, current `current.txt`, `imp_update.txt`, `docs/upstream-sync.md`, `docs/verification/README.md` and the newest `docs/handoffs/` files before continuing. Read more specific AGENTS instructions for edited paths. `imp_update.txt` is the frozen contract and supersedes historical executable snippets in `integrate.txt`, `fast.txt` and older audits. `docs/handoffs/phase-0-security-master-prompt.md` is committed in Phase 1a and explains the previous publication.

The explicit user deferral overrides the daily-upstream routine in AGENTS: do not fetch, inspect, merge or port `milind-soni/OpenMausBot` until separately instructed. Reading the historical sync record is permitted. The new per-phase publication instruction overrides old “no commit/push” statements; release/version/native readiness gates remain in force.

## Completed and published phase scope

### Phase 0 security

Published six files: `server/bot-box/env.ts`, its test, `server/credential-env.ts`, its new test, `imp_update.txt`, `current.txt`.

Blanket OPENBOT_/OPENMAUSBOT_ child inheritance is replaced by deliberate capability allowlists; protected secrets/control-plane aliases and Windows case variants are stripped. The vouched per-instance `OPENMAUSBOT_COMPANY_API_KEY` path remains. Its focused Vitest checks passed 2 files/16 tests; targeted oxlint and diff check passed. See the previous handoff for exact details. This is credential-boundary verification, not native runtime qualification.

### Phase 1a independent VPS preview parity

Published five files: `server/vps-computer.ts`, `server/vps-computer.test.ts`, new `server/vps-tunnel.ts`, `current.txt`, and the Phase 0 master prompt.

VPS screenshot capture now reuses the container's `SCREENSHOT_TRANSFER` contract rather than its former duplicate 1280x1280/quality70 implementation. It creates 1280x720 maximum JPEG previews at quality75 without upscaling, strips the `jpeg:` transfer marker before decoding/returning the image bytes, validates the complete returned image through `wholeScreenshot`, and preserves PNG fallback. Tests cover prefixed JPEG parsing, incomplete-image refusal and actual Pillow encoding when available, including landscape, portrait and small images. The response field retains its existing `png` name while `format` identifies JPEG or PNG, preserving the wire contract.

Existing tunnel helpers were extracted into `server/vps-tunnel.ts` to keep source size bounded. The public `vpsSshTunnelArgs` export remains available through `vps-computer.ts`. Preserve validated aliases/private addresses/ports, loopback SSH forwards to noVNC, and the existing ownership/cleanup behavior; this phase does not enable native browser CDP or publish any new listener.

This completes preview parity only. It does not change container provisioning/image layer, install Obscura/Qutebrowser, provide a real native DualBrowserProvider, enable native packaging, or establish mobile behavior.

## Exact verification status at this checkpoint

| Check | Outcome and scope |
| --- | --- |
| Phase 0 env/credential focused tests | Passed 2 files/16 tests |
| Phase 0 focused oxlint and diff check | Passed |
| Phase 1a container/VPS tests plus index-route ratchet | Passed 3 files/149 tests |
| File-size ratchet | Failed in 5 untouched baseline files; see below |
| Earlier global typecheck | Passed on broader dirty implementation checkout; rerun after audit corrections |
| Earlier global lint | Passed on broader dirty implementation checkout; rerun after audit corrections |
| Earlier i18n check | Passed; 16 languages; rerun after relevant changes |
| Earlier Electron check | Passed, 344 modules; rerun after audit corrections |
| Earlier broader focused browser/host suite | 12 files passed/1 failed, 428 tests passed/1 failed; the failed absent-provider case was being corrected |
| Full `pnpm test` | Running at handoff creation; `/tmp/openbot-full-test.log`; no completed result yet |
| Native/container/Qt/mobile qualification | Blocked; not passed |

The phase-specific command was:

```sh
pnpm exec vitest run server/container-computer.test.ts server/vps-computer.test.ts scripts/testing/index-route-ratchet.test.ts
# PASS: 3 files, 149 tests
```

The file-size ratchet failures concern `server/container-computer.ts`, `server/drivers/acp/core.ts`, `server/drivers/openai-chat.ts`, `server/routines.ts`, and `shared/wire.ts`. The parent confirmed `git diff --exit-code e6145dcb0 -- <these five exact paths>` was clean, proving they are untouched baseline files. Do not raise limits, weaken assertions or claim the full ratchet passed. Keep its baseline failures visible in release verification. Relevant observed sizes included container-computer 1273 versus 1225, ACP core 1767 versus 1755, routines 1573 versus 1570; use current exact output for complete limits rather than reconstructing missing values.

Full `pnpm test` chains Vitest, broker tests, Electron node tests, and packaged-server build/smoke. A running or partially completed chain is not a passing suite. Logs are scratch and can disappear; preserve meaningful outcomes in the next checkpoint.

## Active adversarial audit findings and uncommitted implementation

The parent is correcting these findings in the remaining inherited browser/host/lifecycle implementation. They are not part of Phase 1a's published preview change:

1. Cancellation during old-browser retirement/export needs an inner live-generation/current callback and a separate busy check; do not let the transition's own admission barrier make the current check reject itself.
2. Queued hydration needs live-generation and exact active-context validation after waiting for the session lock, before any secret injection or backend work.
3. Viewer/control export hooks using the bot's primary thread can miss secondary/group contexts. Resolve the actual authorized bot/session context rather than guessing from the primary thread or current panel.
4. Qutebrowser WAL checkpoint code must distinguish a missing database from a missing `sqlite3` executable; swallowing command ENOENT as if no Cookies DB existed hides a prerequisite failure.

The earlier missing-provider defect also needs verified correction: entirely absent native provider must fail before routing/state/notices/retirement/startup, while explicit Chrome remains allowed. An existing regression test describes this. The earlier 428-pass/1-fail run failed this case. Inspect the latest tests rather than assuming an in-progress fix passed.

Remaining pending paths observed after Phase 1a commit creation:

| Area | Paths to inspect |
| --- | --- |
| Routing/config | `server/browser-engine.ts`, `server/browser-engine.test.ts`, `server/browser-dual-routing.ts`, `server/browser-dual-routing.test.ts`, `server/browser/config.ts` |
| Runtime/router | `server/browser-runtime.ts`, its test, `server/browser-engine-transition.ts`, its test, `server/browser/engines.ts`, its test |
| Auth Vault | `server/browser/auth-vault.ts`, its test |
| Host integration | `server/host/browser.ts`, its test, `server/host/dual-browser.ts`, its test, `server/index.ts` |
| Viewers | `server/routes/desktop-viewer.ts`, its test |
| Lifecycle/shutdown | `server/browser-lifecycle-cleanup.ts`, `server/qutebrowser-lifecycle.ts`, its test, `server/host/shutdown-exit.ts`, its test |
| Electron | `electron/main.mjs`, `electron/utility-server-stop.mjs`, its node test |
| Prompt | `server/system-prompt.ts` |
| Existing typing-only test edits to assess | `server/drivers/acp/acp.test.ts`, `server/engine-memory.test.ts`, `server/routines.test.ts`, `server/sessions.test.ts` |

Recheck status and diffs: parent work continues while this prompt is written. These were inherited before this continuation, so preserve them and verify coherent scope before staging. Do not include unrelated dirty work merely to clean status.

## Frozen behavior to preserve during the remaining audit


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

1. Locate the correct release worktree, read authoritative docs/newer handoffs, inspect `git status`, branch/HEAD/remote head, and verify Phase 1a tree `d4537d809bddab7e0a73e2e48f6d037def2648fa` against published `acbb6569ddb3ab36b48848662d3bc8ecc6de9744`. Finish any still-pending explicit-ref fetch/local soft alignment without discarding inherited work.
2. Inspect the full test process/result and `/tmp/openbot-full-test.log`. Record exact exit status, complete suite outcomes and baseline failures. Do not duplicate a still-running full suite unnecessarily. New audit corrections require appropriate follow-up checks even when the earlier full run succeeds.
3. Finish the five audit concerns above (missing provider plus four new findings) with focused failure, concurrent-call, cancellation, stale-generation, ownership and credential-boundary tests. Review caller/callee reality. Keep the frozen independent read-only adversarial audit gate meaningful; do not claim an author self-review is independent.
4. Run the focused inherited browser/host suite after corrections:

   ```sh
   pnpm exec vitest run server/browser-dual-routing.test.ts server/browser-engine-transition.test.ts server/browser/auth-vault.test.ts server/host/dual-browser.test.ts server/host/browser.test.ts server/browser-engine.test.ts server/browser-runtime.test.ts server/browser/engines.test.ts server/browser-lifecycle-cleanup.test.ts server/qutebrowser-lifecycle.test.ts server/host/shutdown-exit.test.ts server/routes/desktop-viewer.test.ts
   node --test electron/utility-server-stop.node-test.mjs
   ```

   Add targeted tests for any extracted helper not covered by this list. Inspect current filenames rather than assuming a stale path. Do not lower assertions, skip failures or expand limits to pass.
5. Finish each coherent guarded Vault/routing/runtime/host/lifecycle phase, update current status/evidence, inspect staged scope and `git diff --check`, then publish to `release/0.1.145` after its checks. Verify exact remote SHA/tree and expected-head lease. Immediately have the handoff sub-agent write a new detailed prompt for that phase and deliver it to the user. Continue remaining authorized work without requesting repeated approval.
6. After the audit gate, complete/repeat broad checks only as required by subsequent changes:

   ```sh
   NODE_OPTIONS="--max-old-space-size=4096" pnpm typecheck
   pnpm lint
   pnpm i18n:check
   pnpm check:electron
   pnpm test
   ```

   Preserve and explain the known unchanged baseline file-size-ratchet failures. Inspect any test typing corrections before committing them; distinguish baseline and introduced failures using actual evidence.
7. Run the isolated control fixture for supported server/conversation checks per `docs/verification/README.md`:

   ```sh
   node --experimental-strip-types scripts/control-omb.ts launch
   # Use the actual printed port in a second terminal:
   pnpm control:omb doctor --url http://127.0.0.1:PRINTED_PORT
   ```

   Verify supported CLI flags. Launch need not accept `--url`; subsequent mutating/control calls require the printed explicit URL. Use the fixture's temporary home/data and fake engine only. Capture meaningful JSON and its persistent log path; Ctrl-C the exact foreground launcher to clean up. Never mutate the user's running app, `~/.openbot`, real accounts or browser profiles.
8. Recheck native/platform facilities if the executor changes. Until verified archive identities/digests, native binaries, hardened container/Qt execution and actual hydration/egress behavior exist, keep real native provider/provisioning/image-layer bump/install/staging/packaging activation blocked. Report the exact prerequisite. Continue independent authorized work, but do not mislabel Phase 1a or guarded libraries as full native Phase 1/2 completion.
9. Before eventual release/version bump, require real native Obscura/Qutebrowser startup, three-real-attempt/notice/Chrome flow, atomic transitions, Auth Vault login/logout/restart/rehydration, egress refusal and authenticated v1/noVNC Companion/Android behavior. Missing Docker/Qt/binaries/mobile/platform/download facilities are blockers, not green tests. Keep package `0.1.144` until the release gate is genuinely satisfied.

## Reporting and handoff standard

For each completed phase give the exact branch/commit, what changed, what the checks prove, actual failures/limitations and the sub-agent-written master prompt file. Separate implemented, unit-verified, integration-verified and externally blocked. Report material progress frequently during sustained work. Preserve this checkpoint as history and create a newer prompt after the next completed/tested/pushed phase.
