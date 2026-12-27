# OpenBot master resume prompt after Phase 0 security publication

> **Archived 0.1.145 checkpoint.** Use the [current handoff](../../handoff.txt)
> and [working agreement](../../inference.txt) for the release branch, restrictions
> and verification steps. The assignments, commands and approvals below applied
> only to this checkpoint.

Checkpoint date: 3 December 2026, Asia/Kolkata. This prompt was written by the handoff sub-agent after the parent reported the completed security phase pushed. It is a historical checkpoint; when a later phase handoff exists, read that newer checkpoint before continuing.

## Mission and latest user instruction

Continue OpenBot's approved Dual-Engine implementation and verification from the existing work. Complete independent authorized work without asking again for permission already granted. The user explicitly changed the publication workflow:

> After completion and testing of each phase push the code to release/0.1.145 branch which is the latest one unless specifically said previously to up the version. After pushing give a complete detailed master prompt that can allow any other AI to easily resume from where left with proper steps and instructions that I give, do this for each of the phase. Do not stop, go ahead continue as per instructions of previous prompt. For the said master prompt create a sub agent that will write it once phase is done.

Therefore finish a coherent phase, run its required checks, publish it to `release/0.1.145`, then ask the handoff sub-agent to create the next detailed resume prompt. This instruction supersedes historical “no commit or push authorized” wording. It does not authorize a release cut, changes to frozen branches/workflows, or bypassing native prerequisites. Do not bump `package.json` yet: it remains `0.1.144`; the earlier release readiness gate controls the eventual `0.1.145` bump.

## Repository and published security checkpoint

| Item | Exact checkpoint |
| --- | --- |
| Repository | `TrashCan-Design/OpenBot` |
| Current release worktree | `/workspace/scratch/be515d501f66/OpenBot-release-0.1.145` |
| Other worktree, frozen | `/workspace/scratch/be515d501f66/OpenBot`, on `codex/windows-installer` |
| Only authorized publication branch | `release/0.1.145` |
| Implementation starting commit | `e6145dcb0d2832d3ffbb69b28f07aaff03ba7c1f` |
| Published Phase 0 commit | `6fddbe03d35a40db50f4435c6dfb395fcc4a217d` |
| Published Phase 0 tree | `4e0dc76700e2586580b1f65915758ea6c80d153d` |
| Commit message | `fix(security): harden child credential environment boundaries` |
| Local original equivalent commit | `c326bd59`, with the same tree, before connected publication |
| Package version | `0.1.144` |

Paths can relocate in a new executor. Locate the repository rather than assuming the historical `/workspaces/OpenBot` path in older documents still exists. Check `git worktree list`, branch, status, current HEAD and remote head before writing. Preserve inherited edits. Do not hard-reset or discard another phase's changes to align a checkout.

The shell's `git push origin HEAD:refs/heads/release/0.1.145` failed with `fatal: could not read Username for 'https://github.com': No such device or address`. The parent used the connected GitHub API to create the exact tree, create its commit with parent `e6145dcb0d2832d3ffbb69b28f07aaff03ba7c1f`, and update only `release/0.1.145` with an expected-head lease. The ref update returned success. The parent verified exact tree identity, aligned local HEAD with `git reset --soft 6fddbe03d35a40db50f4435c6dfb395fcc4a217d`, updated `origin/release/0.1.145`, and confirmed there was no staged diff while preserving all other pending work. Verify the current state when resuming; the handoff writer did not perform any git mutation. The configured fetch refspec only tracked the frozen installer branch: plain `git fetch origin release/0.1.145` populated FETCH_HEAD without updating that remote-tracking ref. Use an explicit destination ref when fetching the release branch, and never align against a stale remote-tracking ref. If credentials remain unavailable, reuse the connected GitHub path, verify exact tree identity and expected remote head, and never force away concurrent work.

## Read before further implementation

Read the actual current contents of:

1. `AGENTS.md`, including any more specific instructions for edited directories.
2. `current.txt`, especially its newest continuation/checkpoint and operational constraints.
3. `imp_update.txt`, the frozen implementation contract. It replaces older executable snippets.
4. `docs/upstream-sync.md`, as historical context only.
5. `docs/verification/README.md`, before server/conversation verification claims.
6. Any newer files in `docs/handoffs/`.

`integrate.txt`, `fast.txt` and older audits are historical references. They do not override `imp_update.txt` or the user's later instructions. The user explicitly deferred OpenMausBot upstream inspection/synchronization. Do **not** fetch, inspect, merge or port `milind-soni/OpenMausBot` until separately instructed, despite the routine daily-sync wording in `AGENTS.md`.

## What Phase 0 actually completed

The published security phase contains these six files:

- `server/bot-box/env.ts`
- `server/bot-box/env.test.ts`
- `server/credential-env.ts`
- `server/credential-env.test.ts`
- `imp_update.txt`
- `current.txt`

The environment gate removes blanket `OPENBOT_` and `OPENMAUSBOT_` prefix inheritance, adds an explicit `BOX_ENV_OPENBOT_NAMES` capability allowlist, refuses host/control-plane secrets and `OPENBOT_CLOUD_` aliases, and compares secret/deny names case-insensitively. The per-instance `allow` path cannot override protected `OMB_`/`OPENBOT_` names or the never-list. `OPENMAUSBOT_COMPANY_API_KEY` remains supported when the actual configured instance vouches for its exact name/value through `instanceEnvNames`; arbitrary legacy environment inheritance remains blocked.

The credential stripper adds current OpenBot aliases for legacy workspace credentials and deletes workspace/control-plane secrets case-insensitively, including lowercase Windows spellings. Safe proxy capabilities and legitimate instance provider keys retain their intended behavior. Frozen documents now record publication authorization and the native activation gate.

Verification reported by the parent for this exact phase:

```sh
pnpm exec vitest run server/bot-box/env.test.ts server/credential-env.test.ts
# PASS: 2 test files, 16 tests

pnpm exec oxlint --deny-warnings server/bot-box/env.ts server/credential-env.ts server/bot-box/env.test.ts server/credential-env.test.ts
# PASS

git diff --check
# PASS
```

These results establish the focused security checks only. They do not establish full typecheck, the full test suite, native browser behavior, or end-to-end readiness. The broader inherited-work suite subsequently reported 12 files passed/1 failed, 428 tests passed/1 failed; its sole failure was the absent-provider fallback defect described below, with correction underway. Global typecheck, lint, i18n check (16 languages) and Electron check (344 modules) also passed on the broader dirty checkout; those results cover that checkout rather than solely the six-file published Phase 0 tree. Independent VPS/container screenshot tests plus the route ratchet passed 149 tests across 3 files. The file-size ratchet reported 5 untouched baseline-file violations (`container-computer`, `drivers/acp/core`, `drivers/openai-chat`, `routines`, `shared/wire`); the parent is recording baseline proof and has not raised thresholds. These outcomes do not establish native browser activation or a fully passing complete test suite.

## Preserved implementation work awaiting audit and testing

The recovered worktree already contained the following edits before Phase 0 publication. They are deliberately preserved and are **not** included in the Phase 0 publication merely because they exist locally:

| Area | Paths present at recovery |
| --- | --- |
| Routing and engine selection | `server/browser-engine.ts`, `server/browser-engine.test.ts`, `server/browser-dual-routing.ts`, `server/browser-dual-routing.test.ts`, `server/browser/config.ts` |
| Runtime transition and dispatch | `server/browser-runtime.ts`, `server/browser-runtime.test.ts`, `server/browser-engine-transition.ts`, `server/browser-engine-transition.test.ts`, `server/browser/engines.ts`, `server/browser/engines.test.ts` |
| Vault/CDP | `server/browser/auth-vault.ts`, `server/browser/auth-vault.test.ts` |
| Host integration | `server/host/browser.ts`, `server/host/browser.test.ts`, `server/host/dual-browser.ts`, `server/host/dual-browser.test.ts`, `server/index.ts` |
| Viewer | `server/routes/desktop-viewer.ts`, `server/routes/desktop-viewer.test.ts` |
| Lifecycle/shutdown | `server/browser-lifecycle-cleanup.ts`, `server/qutebrowser-lifecycle.ts`, `server/qutebrowser-lifecycle.test.ts`, `server/host/shutdown-exit.ts`, `server/host/shutdown-exit.test.ts` |
| Electron | `electron/main.mjs`, `electron/utility-server-stop.mjs`, `electron/utility-server-stop.node-test.mjs` |
| Prompts | `server/system-prompt.ts` |
| Independent VPS JPEG parity | `server/vps-computer.ts`, `server/vps-computer.test.ts`, `server/vps-tunnel.ts` |
| Existing test typing corrections to inspect | `server/drivers/acp/acp.test.ts`, `server/engine-memory.test.ts`, `server/routines.test.ts`, `server/sessions.test.ts` |

Reinspect the current `git status` and diffs: the parent may have corrected or published some of these since this checkpoint. Do not blindly stage every dirty file into one phase.

The parent found a concrete defect during continuation: `server/host/dual-browser.ts` lacked the contract's early missing-provider guard. Without correction, an entirely absent provider could mutate routing state and synthesize three failures before falling back to Chrome. The existing test `fails closed on an absent native provider without synthesizing readiness attempts or fallback` already describes the required behavior. The parent is correcting this before publishing the host/routing phase. Verify actual code/test outcome before treating it as fixed.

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

1. Locate the proper release worktree, inspect status/HEAD/remote head and newer handoffs, read the authoritative docs, and preserve inherited work. Confirm Phase 0 published SHA and exact tree. Resolve any local/API commit alignment without losing pending edits.
2. Complete the adversarial audit of inherited routing/Vault/runtime/lifecycle/host seams against callers and actual contracts. Correct the missing-provider guard before selection or state mutation, preserve explicit Chrome, and verify installed-provider attempts count only actual bounded readiness/startup failures. Do not claim this audit is independent if it was performed solely by the implementation author; arrange the frozen independent audit gate with exclusive ownership where available.
3. Inspect the correction and rerun the focused suite when its code changes require it. The earlier broader run had the sole absent-provider failure: 428 tests passed and 1 failed. Its parent-run log was `/tmp/openbot-focused.log`, which is scratch and may disappear:

   ```sh
   pnpm exec vitest run server/browser-dual-routing.test.ts server/browser-engine-transition.test.ts server/browser/auth-vault.test.ts server/host/dual-browser.test.ts server/host/browser.test.ts server/browser-engine.test.ts server/browser-runtime.test.ts server/browser/engines.test.ts server/browser-lifecycle-cleanup.test.ts server/qutebrowser-lifecycle.test.ts server/host/shutdown-exit.test.ts server/routes/desktop-viewer.test.ts server/vps-computer.test.ts
   ```

4. Finish independent VPS JPEG parity as its own coherent phase if its audit/tests pass. Preserve `jpeg:` prefix, 1280x720 quality 75, complete image validation, prefix stripping and PNG fallback. Audit `server/vps-tunnel.ts` against its callers; never expose tunnels publicly. Publish only verified scope and ask the handoff sub-agent for that phase's master prompt immediately after the push.
5. Finish coherent guarded Vault/routing/runtime/host/lifecycle changes, with targeted failure/cancellation/concurrency/stale-generation/credential-boundary checks and the audit gate. Publish each completed/tested phase to `release/0.1.145`; create its sub-agent handoff after publication. Keep native activation opt-in and fail-closed.
6. Run Wave 4 broad checks after the audit gate. Use exact exit statuses and preserve actual failures:

   ```sh
   NODE_OPTIONS="--max-old-space-size=4096" pnpm typecheck
   pnpm lint
   pnpm i18n:check
   pnpm check:electron
   node --test electron/utility-server-stop.node-test.mjs
   pnpm test
   ```

   `pnpm test` includes Vitest, broker tests, Electron node tests and packaged-server build/smoke. A partial chain is not a fully passing suite. Inspect any pre-existing test typing changes before including them, and distinguish baseline failures from changes introduced here with evidence.
7. Follow `docs/verification/README.md` for an isolated server fixture:

   ```sh
   node --experimental-strip-types scripts/control-omb.ts launch
   # Use the launcher's printed URL explicitly in the second terminal:
   pnpm control:omb doctor --url http://127.0.0.1:PRINTED_PORT
   ```

   Inspect supported flags; do not assume launch accepts `--url`. Use only disposable fixture home/data and fake engines. Keep the JSON/evidence/log path, then Ctrl-C the exact foreground launcher for cleanup. Never mutate `~/.openbot`, the running app, real accounts or browser profiles. Harness success alone does not establish native browser/mobile behavior.
8. Recheck native/platform prerequisites. Continue applicable independent work; keep blocked native activation and qualification clearly recorded. Do not claim all phases complete or bump/release while required native/login/logout/rehydration/egress/viewer/mobile evidence is absent.
9. For every phase publication, update current status and evidence, inspect staged scope/diff, publish only to the requested branch, verify the remote SHA/tree and preserve concurrent work. Tell the user what changed, the test outcomes and material blockers; deliver the complete sub-agent-written resume prompt as a file. Keep progress updates frequent during sustained work.

## Completion reporting standard

Separate implemented, focused-unit-verified, integration-verified and externally blocked. Give exact phase commit SHA and branch, meaningful passed/failed checks, and the next required action. Do not describe unrun native/mobile tests as passed, or a guarded library as an enabled real Dual-Engine runtime. Preserve this checkpoint as history and write a newer master prompt after the next completed phase.
