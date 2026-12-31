# OpenBot Phase 5b — master continuation prompt

> **Archived 0.1.145 checkpoint.** Use the [current handoff](../../handoff.txt)
> and [working agreement](../../inference.txt) for the release branch, restrictions
> and verification steps. The assignments, commands and approvals below applied
> only to this checkpoint.

Prepared 3 December 2026 in the actual Codespaces checkout `/workspaces/OpenBot`. This is a post-publication handoff for the completed **Phase 5b Electron fixture correction subset**. It does not complete Phase 5, native Dual-Engine implementation, packaging or release qualification. Read this entire file before acting, then verify the actual repository and any newer evidence. Newer user instructions and actual source/evidence control over dated statements.

## Mission and controlling authorization

Continue the already authorized Dual-Engine implementation, verification and per-phase publication on **TrashCan-Design/OpenBot**, **release/0.1.145 only**. Do not ask again for implementation, commit or push permission already granted. Finish eligible independent work, test and independently audit each coherent phase/subphase, push its exact reviewed commit to that branch, verify remote commit/tree, then assign a subagent to write the next complete master prompt. A documentation-only handoff delivery commit does not recursively require another phase/handoff.

The latest user also explicitly requests Codespaces limitations in this six-column format: **limitation name; severity; solvable or not; description of limitation; potential solution; potential bypass and its consequences**. Report facilities and software failures separately. Do not imply that a bypass of a security boundary is acceptable.

Explicit upstream deferral overrides the daily upstream rule in root AGENTS.md: **do not fetch, inspect, synchronize, merge or port milind-soni/OpenMausBot until separately requested**. Existing local sync-ledger reading is allowed. No upstream work occurred in this continuation.

Keep `main`, `codex/windows-installer` and `.github/workflows/package-win.yml` untouched. No merge into those branches, tags, release cut, installer synchronization, native self-updates or package-version bump. Package remains **0.1.144**. Preserve `com.openmausbot.app`, `com.openmausbot.companion`, legacy reads and the existing sixteen locale catalogs. No deferred browser_batch, Windows vendor rebuild, old bugs1.txt backlog or optional upstream feature work is authorized by this task.

Use supported real subagents with exclusive file ownership, independent adversarial review, corrections returned to owners, and post-push handoff writer. Current tools support Codex agents; do not claim Claude, Gemini or unavailable models participated. Historical model preferences are not evidence of actual participation. Coordinate shared interfaces before edits; parent alone performs Git mutations/publication.

## Verified identities and publication

| Checkpoint | Published commit |
| --- | --- |
| Fork release/0.1.144 parent | `d1769e311b662270d4a95bdf6ae0aa7e70767122` |
| Original implementation baseline | `e6145dcb0d2832d3ffbb69b28f07aaff03ba7c1f` |
| Phase 0 security/contracts | `6fddbe03d35a40db50f4435c6dfb395fcc4a217d` |
| Phase 1a VPS previews | `acbb6569ddb3ab36b48848662d3bc8ecc6de9744` |
| Phase 2a guarded browser foundation | `8b88f0f7f85e98d963989c485e73309e93856693` |
| Phase 4a graceful shutdown/guidance | `40e48771251bbdafbb0462680be17a359d1048ed` |
| Phase 5a typed fixtures/verification checkpoint | `1e1fd280e63ec1ad58ef90dec0fc9fc24c9862b0` |
| Prior final documentation save | `71fed9aa4828b0a2f3a4b8b85775fa3cbbfb4927` |
| **Phase 5b Electron fixtures/report** | **`5d380bfcb08833206c79ecba9c76ea8e4d028cb6`** |

At this handoff's drafting, local HEAD and fetched `origin/release/0.1.145` both identify Phase 5b, tree **`6f22a228dba717c8a3c4adc327115cdf1772a149`**. Its parent `71fed9aa...` has tree `f1acf85b352748e0297b57a07d182db7a344b216`. Phase 5b was pushed normally; pre-push lint, typecheck and locale gates passed. Shell authentication works here and GitHub reports push permission. No hook bypass was used.

The initial clean local checkout was `e6145dcb0...`, tree `b48f902a299d29d627ec67518a16f2f09c2a8736`, six commits behind the explicitly fetched fork release tip. It was safely fast-forwarded to `71fed9aa...`. No user edits were discarded. A later explicit fetch found no newer tip before Phase 5b publication.

This handoff will itself require a documentation-only follow-up commit. Discover and verify that descendant rather than assuming its unknown future SHA. Do not reset to Phase 5b if newer work exists. Fork release/0.1.145 descends from fork release/0.1.144; it is **not** upstream release/v0.1.145 or similarly named upstream tags. Fetch only the authorized fork ref with `--no-tags`.

## Reading order

1. Actual root and applicable nested AGENTS.md; current user instructions take precedence over stale historical instructions.
2. `current.txt`, including latest continuation/index; early inventory is historical and incorrectly describes now-landed foundations as absent.
3. `imp_update.txt` in full: frozen contracts replace stale snippets in integrate.txt/fast.txt.
4. This handoff, any newer handoff, `docs/handoffs/phase-5a-verification-master-prompt.md`.
5. `docs/verification/codespaces-resume-2026-12-03.md` and `docs/verification/dual-browser-foundation-2026-12-03.md`. Distinguish published report content from subsequent worktree updates.
6. `docs/verification/README.md` and relevant headless-cli/browser-live/desktop-viewer/shared-vps-desktop/vps-recovery/group-local-vm/Podman recipes.
7. CONTRIBUTING.md, SECURITY.md, LICENSING.md; existing `docs/upstream-sync.md` as history only.
8. For touched concerns: shared-desktop-safety-plan, browser-packaging, linux-desktop, computer-use-integration, mobile/android-strategy, releasing and windows-installer-build documentation. Release documents do not authorize protected release work.

Verify paths/symbols with rg before editing. Historical context.md, external audit results, temporary tool sessions and dead scratch paths are not current authority or fresh test evidence. Do not claim to have read the historically absent code_apk.txt.

## Phase status and the completed subset

Phase 0 is complete within its security scope. Phase 1 remains partial: 1a preview parity is complete, native provisioning is not. Phase 2 remains partial: 2a guarded Vault/routing/lifecycle/host seams are complete, concrete provider/transport/real auth are not. Phase 3 native packaging is unimplemented/blocked. Phase 4 remains partial: 4a shutdown/guidance is complete, Windows/native viewer/mobile readiness is not. Phase 5 remains incomplete: 5a and now **5b** are completed checkpoints, not a green full suite or release.

Phase 5b changed only:

- `electron/cloud-home.node-test.mjs`: replaces a source slice expecting absent rememberCloudHome with actual ensureCloudAccount/connectCloudHome/activateCloud behavior; proves refusal before opening a window, persistence, navigation, network probes or dialogs, while retaining explicit synthetic-client checks. No hosted account behavior was restored.
- `electron/use-my-mac.node-test.mjs`: shares a dedicated disposable Plans child folder instead of broad tmpdir; root/home policy and grant assertions remain intact.
- `docs/verification/codespaces-resume-2026-12-03.md` and its link in the verification README.

An independent agent reviewed actual caller/callee behavior and found no blocker. Full release qualification remains open despite these two targeted fixes.

## Current uncommitted work and owner locks

**The worktree is deliberately dirty with subsequent ratchet extractions. Do not discard, stage indiscriminately, or report them as published Phase 5b code.** A full test run was started on their stable snapshot. Do not edit those sources while that execution is being assessed.

| Owner | Exclusive files | State |
| --- | --- | --- |
| `/root/baseline_triage` | server/drivers/acp/core.ts; new acp/image-blocks.ts and acp/reasoning-replay.ts; server/drivers/openai-chat.ts; new openai-chat-replay.ts | Exact moved bodies; core 1753/1755, OpenAI 977/1000; focused lint passed; independent audit passed |
| Coordinator `/root` | server/container-computer.ts; new server/container-image.ts; server/routines.ts; new server/routine-clone.ts; shared/wire.ts; new shared/skills-wire.ts | Builder/owner of cohesive extractions; container/VPS/ratchet 148 passed, one skipped; routine checks 196 passed; final broader integration pending |
| `/root/capability_audit` | No source ownership: independent read-only auditor, OS dependency setup and E2E verifier | Independent review and facilities evidence; not the container/routine/wire builder |
| `/root/electron_fixtures` | Two Electron fixture test files during Phase 5b; read-only driver audit and lending triage afterwards | Phase 5b published; driver audit found no behavior/cycle issue; lending timeout cause unresolved |
| Coordinator `/root` | Git/publication, verification report/index and integration | Report may contain newer uncommitted evidence; inspect actual diff |
| Post-push HandoverWriter `/root/baseline_triage` | Only this new handoff file | Documentation delivery; no Git mutation by writer |

Only the parent assigns new helpers or changes these locks. Drivers were reviewed by an agent other than their builder. Confirm any later reviews and corrections from actual messages/evidence, not this dated table. Never race commits or pushes.

## Current execution evidence

Node **24.22.2**, pnpm **10.33.0**, Ubuntu 24.04 x86_64, about 8 GiB RAM. Frozen-lockfile installation passed without manifest/lockfile drift. Existing build policy skipped core-js/workerd lifecycle scripts; no build-policy override was used. Codex CLI 0.173.0 and actual supported collaboration tools are available.

A disposable Unix-domain socket create/bind/connect/cleanup succeeded. Docker **29.9.2-2** performed real bounded disposable BusyBox execution: exact digest `sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec`, non-root, network none, read-only, all capabilities dropped, no-new-privileges, CPU/memory/PID bounds, no mounts/public ports, exact automatic cleanup. This establishes daemon execution only. SQLite **3.53.4** and socat **1.8.0.0** exist. Prior executor Unix EPERM/no-Docker/no-SQLite/no-socat blockers are not current facts.

Obscura, worker, Qutebrowser/PyQt6/WebEngine, qualified display/XFCE/Xvfb, approved agent-browser/Google Chrome and ADB were absent at initial inspection. Source still has image layer7, no concrete production DualBrowserProvider, no install_obscura, and no native bundle activation. Ordinary container execution does not qualify hardened Qt/browser behavior. No Windows/Android/macOS worker was qualified. Verify downloads/provenance rather than assuming repository network access proves native-asset access.

| Check | Latest actual outcome |
| --- | --- |
| Two changed Electron fixture files | 50 passed, no skips, exit0 |
| Existing shared-drive security tests | 6 passed, no skips, exit0 |
| Typecheck with 4096MiB heap; full lint; i18n | Passed; exactly16 catalogs; normal pre-push repeated these gates successfully |
| Full Electron node suite | 1513 passed,12 skipped,one failed,exit1 |
| Isolated lending-file rerun | 19 passed,no skips,without edits; does not establish original failure cause |
| Electron checker | Initially failed on missing Linux runtime libraries; OS package setup now exited0 and ldd has no missing entries; checker rerun passed 344 modules, exit 0 |
| Stable ratchet container/VPS/ratchet subset | 148 passed, one skipped, 3 files, exit 0; the real JPEG conversion case in vps-computer.test.ts skipped because local Python Pillow is absent; fake transfer/PNG fallback tests passed |
| Stable ratchet routine subset | 196 passed,2files,exit0 |
| Seven changed-driver-related suites | 479 passed,11 failed,2files failed/5passed,exit1,150s |
| Baseline driver reproduction | Archived5d380bfcb reproduces all exact11 failing test identities; no new extraction regression identified |
| **Full pnpm test** | **Running; first index suite failures reported, no completed result or green claim** |
| Existing packaged-server smoke | All printed checks green; exact process exit poll pending at this update; does not qualify native packaging |
| Native/platform/mobile acceptance | Unqualified |

Full Electron's remaining failure: `electron/lend-automatically.node-test.mjs`, “a grant kept from before keeps its folders, which Files keeps copies of, and the terminal its account lent, as the menu's switch”, timed out waiting for command answer at line281. The isolated file passed19/19. Its five-second result deadline overlaps a five-second shell-PATH probe, a candidate for investigation, **not a proven cause**. Do not add sleeps or weaken assertions. The twelve skips are two Windows PID cases, three machine-identity cases, one root-owned PID case, two Windows terminal cases, two filesystem case/Unicode cases, one macOS modifier case and one Electron relaunch case. Exact annotations remain in the full log; skips do not qualify those targets.

The focused driver failures are software contract/fixture issues, not denied sockets:

- Six permission-card assertions expect legacy shell_exec/audit_write/whop_payments_list while actual canonical names are mcp__shell__exec/mcp__audit__write/mcp__whop__payments_list.
- Three transient HTTP/network retry assertions expect one request but observe three; retain the actual bounded retry/no-mutation-replay contract while diagnosing fixture expectations.
- Two Cerebras browser/image cases wait for events conflicting with its mandatory computerUse:false/imageInput:false policy. Never enable Cerebras vision to satisfy them.

Baseline evidence: `/tmp/openbot-driver-baseline-ikzhg9_r` was created from `git archive 5d380bfcb...` with existing node_modules symlink; safety-floor baseline5pass2fail, tools baseline112pass9fail. Every failure identity matches the stable extraction run. Extracted helper bodies were mechanically compared against baseline and match after export-keyword/module relocation. Origin evidence does not make failing checks green or settle every downstream assertion.

The full `pnpm test` was launched on the stable uncommitted extraction snapshot; coordinator tool session **57882** is a same-executor handle only, not a portable restart capability. Preserve it if still alive; discover actual process/status after resume. Do not silently interrupt it, launch duplicate heavy runs, mutate its source, set exclusion flags or confuse current missing output with completion. Vitest files run serially; historical Linux scheduling weights sum approximately105minutes over363measured files, not a current duration guarantee or full inventory. Chain is Vitest && broker && Electron && packaged-server; an early failure prevents later stages. Separately passing a stage does not make the chain green.

Raw current evidence resides under `/tmp/openbot-resume-evidence/`: driver-ratchet.log, driver-baseline-tools.log, driver-baseline-safety.log, driver-baseline-path, full-test.log, container-ratchet.log, routine-ratchet-final.log, electron-full.log, lend-automatically-focused.log, electron-fixtures-before.log, electron-fixtures-after.log, shared-drives.log, install.log, typecheck.log, lint.log, i18n.log, electron-syntax.log, os-deps.log, docker-pull.log, docker-execution.log, fixture-doctor.json, fixture-bots.json, fixture-run.json, push-5b.log. Temporary files may expire; commit meaningful outcomes, exact statuses and durable report references.

## Isolated conversation proof

Actual foreground `node --experimental-strip-types scripts/control-omb.ts launch` printed **http://127.0.0.1:20522**, childPID23273, temporary data `/tmp/openmausbot-verify-data-uKyyfS`, retained server log `/tmp/openmausbot-verification-evidence/server-1796297716093-23111.log`. Explicit-URL doctor and bots passed; doctor showed no health problems and unavailable agent-browser warning.

One run used synthetic bot `ed4ad58f-9a2c-459c-a5c4-1b0f3f6bb7a4`, text “Reply with the fixture verification result.”, wait turn, timeout30s, same explicit URL. It settled/completed in thread `d9ca406b-55af-468f-bf88-8570958e84e6`, with “hello from fake claude” and synthetic Bash activity. One execution, no replay. Exact launcher Ctrl-C cleanup exited0. This newly proves fake conversation/broker behavior, **not native browser readiness or a real model**. Dated URL/PID/data are no longer endpoints to reuse.

For any new server/conversation verification follow docs/verification/README.md: inspect supported flags, launch fresh foreground fixture, use its printed explicit URL, retain wait/messages action/result JSON, and Ctrl-C that exact launcher. Never mutate live ~/.openbot, running desktop app, real accounts or profiles. Never kill by name or delete broad temporary roots. Do not pass Codespaces/GitHub credentials wholesale into app fixtures/browser processes. UI/settings/global shortcuts/microphone/updater/native-platform behavior need real appropriate fixtures beyond headless control.

## Codespaces limitations — required six fields

| Limitation name | Severity | Solvable or not | Description of limitation | Potential solution | Potential bypass and its consequences |
| --- | --- | --- | --- | --- | --- |
| Workspace disk headroom | High | Solvable with storage | Last writer probe:32GiB workspace91% used,3.0GiB free; /tmp39GiB free. Large image/package acquisition may exhaust workspace. | Expand capacity or use qualified build runner; inspect image storage before downloading. | Disposable source archives/logs may use /tmp; temporary evidence can expire and this does not qualify durable package capacity. |
| Long serial verification | Medium | Solvable with time/capacity | Full chain is pending; serial suite has substantial recorded duration. | Let exact run finish with complete logs/status and adequate memory. | Focused suites help diagnosis but cannot replace successful full applicable chain; excluded subsets remain incomplete. |
| Native prerequisite gap | Critical for activation | Conditional on qualification | Approved exact Obscura/worker and actual hardened Qt, storage and egress evidence are missing. | Verify reviewed bytes/layout/licenses/CLI/CDP and real disposable guest behavior first. | Independent safe library/test work may continue; fake readiness or widened privileges invalidate activation evidence. |
| Windows/Android targets | High | Requires suitable facilities | Linux Codespace does not establish packaged Windows cleanup or real Android viewer/auth flows. | Appropriate runner/device/emulator with disposable profiles. | Injected tests qualify logic only; unsupported platform claims must stay open. |
| Electron shared libraries | High for initial checker; setup resolved | Yes | Initial runtime loader lacked libraries; OS setup succeeded, ldd missing entries are zero, and the checker then passed 344 modules, exit 0. | Rerun exact Electron check and retain result. | Node-only checks are narrower evidence and do not establish native GUI readiness. |

Unix sockets, disposable Docker, SQLite, socat and shell push authentication now work. Do not carry their historical absence forward. Inherited driver failures and the unresolved lending timeout are separate software/test findings, not blanket Codespaces excuses.

## Frozen security and architectural contracts

Preserve current Phase0 environment hardening: explicit safe-variable allowlists, case-insensitive credential stripping, no blanket OPENBOT_/OPENMAUSBOT_ propagation, and vouched per-instance OPENMAUSBOT_COMPANY_API_KEY exception. Preserve VPS/container screenshot1280×720 JPEG75/no-upscale, jpeg: stripping, whole-image validation and PNG fallback. Do not redo already-fixed screenshot race.

Dual default read-only/autonomous backend is Obscura; GUI/auth/viewer escalates to pinned Qutebrowser, including empty internal-MCP prompts. Explicit “use chrome” or OPENBOT_BROWSER_ENGINE=chrome persists Chrome. Entirely missing provider refuses **before state selection/mutation, notice, retirement or startup**. Installed-provider fallback requires three actual bounded safe infrastructure failures, each counted once; success resets; selector404/cancellation/refusal/takeover are not infrastructure failures. Persist pinned Chrome and **await delivered user-visible notice before any Chrome spec/preparation/dispatch**; missing/failing notifier fails closed. Logging is not delivery. Never replay an uncertain dispatched mutation.

Provider available reports capability, not readiness. Under serialized logical-session transition/live generation/resource claim: pure resolve returns exact BrowserSpawnSpec and closes every bounded probe; retire/export/close old backend; only then prepare exact backend/spec/identity/connection/egress; recheck and connect/dispatch. Resolve retains no reservation/startup. Failed retirement/export blocks startup. Recheck through every await/nested export/close. Reject human ownership/takeover/release, active action/call, held lane or uncertain outcome; distinguish own admission barrier from busy check. Preserve caller's logical claim; forget stale refs/snapshots/frames/tools/viewport. Skip standard Chrome launcher for both dual namespaces. Sessions /^[A-Za-z0-9_.-]{1,96}$/; namespace /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/ participates in profile identity. Thread states500max/24hTTL protect active transitions; dual idleTTL300000ms with validated overrides/config precedence, sweep60000ms distinct.

Vault uses AES256GCM,32-byte key converted from browserEngineEncryptionKey hex, random12-byte IV, private modes/exclusive uniquePID+UUID temp/atomic replacement, whole canonical-dataDir/bot transaction serialization. Only ENOENT returns null; corruption/I/O throws. No lossy bot-path collisions or secret logging. Raw CDP export is verified Qutebrowser-only, top-level sessionId. Prefer proven native safe Obscura injection; otherwise restricted ObscuraHydrationCdp only target-scoped frozen methods and exact-origin storage initialization in isolated world openbot_auth_vault. Actual isolated-world localStorage remains pinned-binary prerequisite. Never broaden omb-cdp or use global Cookie header. Host-only explicit OR __Host- OR dotless domain; exact host/domain label/public-suffix/prefix/path/protocol/expiry/SameSite checks; preserve session cookies; verify actual name/domain/path/value/security tuples. Required dropped cookies escalate. Successfully read empty localStorage deletes stale origin; unreadable means unknown. Deterministic tab merge. Fresh disposable hydration target only; cookies/localStorage only,16MiB vault,64page targets; no implied sessionStorage/IndexedDB/service-worker parity.

Hydration captures expected context before lock, revalidates generation/claim inside, holds runtime lane/action barrier; human/stale contexts get no secrets, pending hydration blocks idle and delays takeover. Viewer/control export only actual authorized bot/secondary/group contexts with audience visibility rechecked inside lock. browserIntegration fifth argument carries actual prompt/thread; internalMCP retains existing authorized capability/session without minting turn. Real routes are /computer/viewer-close and /computer/control release; no /computer/leave. Await exports before ordinary destructive idle/close and within bounded shutdown. CDP grants no person's-own-Chrome egress exception.

Linux shutdown verifies PID identity/profile before TERM,wait≤3s, verified cookie WAL checkpoint, KILL still-matching survivors inside global8s; missing DB skips, missing sqlite with DB throws. Never host-signal guestPID or reused/exitedPID. Guest-specific teardown remains unimplemented. Electron private graceful shutdown waits9500ms for real exit, then bounded asynchronous Windows taskkill/T/F≤2000ms per attempt plus fallback/final bounds; real packaged Windows evidence missing. BrowserLive is v1SSE; v2/files remain Chrome-only unless bridged/qualified. Android SSE differs from HTTPS noVNC; absolute HTTPS host/bearer/Origin/ownership/reconnect must be tested. Companion relative join rewriting is unqualified; never weaken auth (port8810 rejects Origin before token).

Native gate precedes provider/image/staging/manifest/pin/package activation. Require actual reviewed Obscura v0.2.6+ archives,size/SHA256, extracted obscura+worker identity/layout/licenses,CLI/CDP,native/isolated storage,egress; pinned Qutebrowser/PyQt6-WebEngine hardened guest startup. Approved base docker.io/trycua/xfce-cua digest sha256:274eb636f5cf3fc58f705916ee72b7a701270b3877369d08533a385c5325be9b,DISPLAY=:1,cap-dropALL plusSETUID/SETGID. Only after gate: inlineDockerfileRUN/noCOPY,layer7→8,hashed isolated persistent bot profiles,ephemeral guest-loopback CDP ports,verified dockerexec/SSH socat stdio/no publishedCDP,actual runtime install_obscura preserving updateflock/traps/FDs,guest identity-safe teardown. Host-only installs do not populate guests. Packaging must extend exact specifications/staging/resolution/manifests/licenses/after-pack/platform smoke together; no arbitrary packagedLinux PATH fallback.

## Permanent exclusions

No Boat VMs or Boat Cloud (`BOX_TOKEN`, `computer:"cloud"`, `BOAT_CI=on`, `boat-xlarge`); MausBot hosted accounts/sign-in, Starter caps, billing or Team Clouds; Relay, `serve --relay` or phone relay; hosted Admin connectors, cloud-home deployment or hosted HTTPS tunnels; guest Meet/Teams/Jitsi bots; ModelGo/Kiro; default managed Composio; SMTP sign-in; @devs/report_bug telemetry; mandatory gcloud; default-on PostHog, autocapture, pageviews, surveys or remote flags. Retain legitimate self-hosted remote computers, Tailscale, Caddy/nginx and optional user-configured services. Dormant sources are not permission to enable hosting.

No Ungoogled Chromium, Helium, Steel, browser-use, Playwright MCP, Chrome DevTools MCP, browserless, Lightpanda, sharp, Python asyncio Qutebrowser bridge or Python computer-server. No non-CUA input through axstream, cliclick, robotjs, nut.js, xdotool or /dev/uinput; no privileged app containers, Wayland bypass or decorative overlay. Preserve Linux `--no-overlay` and SquashFS 0755/0775 protections. Never change `BATCH_RUNNERS = new Set(["run_steps", "run_script"])`; no eval batching or deferred browser_batch; no MCP inputSchema oneOf/anyOf/allOf/const/format; no Groq/Cerebras vision. No native self-updaters or unverified pins, MinGW rusty_v8/dynamic runtime workaround, unsigned publisherName, dist-server commits or Actions artifacts treated as updater feeds.

No public Docker, VNC, CDP or harness listeners or public Codespaces forwarding; no wildcard remote-allow-origins, hardcoded Qutebrowser 9223, leading -- in c.qt.args, shell:true, unsafe cmd.exe quoting, secrets in argv/logs or blanket secret-prefix propagation. Obscura must not receive NO_PROXY, no_proxy, AGENT_BROWSER_PROXY_BYPASS or Chrome-only flags. No global Cookie headers, raw export privileges in model hydration, permission-broker/owner/claim/egress bypass, shared VM/VPS deletion for one bot, or uncertain mutation replay. Preserve omb-cdp prohibition of Runtime.enable/addBinding, Console.*, Debugger.*, Profiler.*, HeapProfiler.*, Tracing.*, SystemInfo.* and Network.getAllCookies. No extra languages, application-ID migration, frozen-branch changes, upstream ref collision, weakened assertions, raised ratchets, correctness-lint suppression, unlinked verification docs, live profile testing or fabricated independence/native readiness.

Comments only license/attribution, external versioned facts, public-contract docs, upstream issue links or security invariant/open risk. No narration/history/cross-file pointers/banners/commented-out code. Extract clear helpers/types instead. Preserve all sixteen catalogs: en,de,es,fr,hi,it,ja,ko,pl,pt-br,ru,tr,uk,vi,zh,zh-tw.

## Ordered next actions and acceptance

1. Verify actual checkout/status/instructions/local and remote SHA/tree/version, preserving every dirty file above. Inspect origin sanitized identity; fetch only `git fetch --no-tags origin refs/heads/release/0.1.145:refs/remotes/origin/release/0.1.145`. Review newer changes; safe fast-forward only, no reset/clean/force-push. No upstream fetch. Establish active test process, ownership and current disk before work.
2. Keep stable extraction source unchanged until full-run evidence is understood. Obtain full result/exit/skips; classify failures individually. The Electron checker has passed after OS dependency setup; rerun only if later changes require it. Reconcile ratchet checks/independent audit and meaningful type/lint/i18n/package checks for extraction. Use NODE_OPTIONS=--max-old-space-size=4096. Do not declare a passing extraction-related subset a full suite pass. Correct any introduced regression before publication; inherited software failures need transparent separately coherent fixes.
3. Complete independent review and publish a coherent tested ratchet subphase only if evidence supports it, preserving all public exports/behavior/thresholds. Stage exact intended files. Check remote head immediately before push, normal hooks, push only HEAD:refs/heads/release/0.1.145, refetch exact ref, verify commit/tree. No blanket staging, hook bypass, tags or protected paths. Then new subagent handoff and documentation-only follow-up; keep parent phase5 open.
4. Diagnose software failures: canonical permission names, bounded transient retries/no-mutationreplay, Cerebrastext-only contracts, unresolved lending timeout. Preserve assertion strength and safe behavior; do not restore hosting, expand vision, disable tests or hide load races. Run full applicable checks to completion; exact skips require target coverage. Record source SHA/worktree snapshot,facility,command,exit,failed/skipped cases and durable evidence. No fake green chain.
5. Qualify native prerequisites before any activation: exact reviewed bytes/pins/layout/licenses and actual CLI/CDP/storage/egress, hardened pinned Qt/XFCE guest. If missing evidence remains, report exact facility/provenance blocker and continue eligible work only. Do not fabricate pins, bypass network policy or create fake ready provider.
6. After that gate, complete native provisioning,persistent profiles,guestport/tunnels,install/update,provider/transport/wiring in frozen lifecycle order. Verify bounded partial-startup cleanup,identity/ownership/cancellation/takeover/concurrency,bot/audienceisolation,actual three failures+deliverednotice+pinnedChrome/no replay,login/logout/emptyorigin deletion/restart/rehydration,multitab/cookierules/egress/idle/shutdown.
7. Complete native platform packaging with exact manifests/licenses/resolution/startup smoke; truthful dual readinessUI only after real readiness. Real Windows shutdown/relaunch, v1SSE and authenticated HTTPSnoVNC Companion/Android require suitable runners/devices and separate acceptance; Chrome-onlyv2/files remain explicit limits.
8. Close release readiness only after complete successful pnpmtest,type/lint/i18n/Electron/ratchet/package gates and actual native/auth/egress/platform/mobile acceptance with justified skips/coverage. Version/release publication remain deferred pending authorized release/version instruction; branch pushes are not releases. Do not claim all phases complete while provider/package/platform gaps remain.

Report concrete completed scope, exact verified published identities, implemented versus unit/integration/native proof, every unresolved failure/skip/limitation in requested format, and next acceptance steps. Continue already authorized eligible work without a repeated permission loop.
