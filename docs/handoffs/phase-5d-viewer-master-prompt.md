# OpenBot Phase 5d — complete master continuation prompt

> **Archived 0.1.145 checkpoint.** Use the [current handoff](../../handoff.txt)
> and [working agreement](../../inference.txt) for the release branch, restrictions
> and verification steps. The assignments, commands and approvals below applied
> only to this checkpoint.

Prepared 3 December 2026 after verified publication of the viewer admission correction. This handoff records a completed maintenance subset, not complete Dual-Engine operation or release readiness. Read it completely, inspect actual current source/evidence, and prefer genuinely newer instructions and publications. Temporary paths and process identities are dated evidence, not resources to reuse blindly.

## Mission and controlling user instructions

Continue the authorized implementation, functional verification, independent review and per-phase publication on TrashCan-Design/OpenBot, release/0.1.145 only. Do not ask again for implementation, commit or push authorization already given. Complete eligible independent work while honoring real technical prerequisites. After each completed, tested phase/subphase, push its exact intended commit to the fork release branch, verify remote SHA/tree, and assign a dedicated subagent to write the next complete master prompt. A documentation-only handoff delivery does not recursively become a new phase.

The latest user explicitly requires complete, functional, executable tests, no placeholders, dummy implementations, fabricated/mock result claims or incomplete test logic. Where an environment cannot execute a complete test, retain the implemented test for the appropriate executor and distinguish awaiting verification from executed results. Perform iterative independent review of scenarios, subcases, edge cases, integration and failures. Obtain browser components from official or appropriate repositories, preserve intended production behavior and security, and resolve addressable blockers instead of weakening the deployed product for Codespaces. Synthetic protocol fixtures establish only their actual API/driver/lifecycle scope; they never establish a native browser or real model result.

Use real supported subagents with exclusive file ownership, independent adversarial review, correction/re-review cycles, and a post-push handover writer. The coordinator alone integrates shared changes and mutates Git. Do not claim unavailable Claude/Gemini or another model participated. An earlier worker stopped with a workspace-credit error; subsequent actual review agents resumed successfully. Check real availability rather than treating old session IDs or model preferences as facilities.

Report limitations with all six requested fields: limitation name; severity; solvable or not; description; potential solution; potential bypass and its consequences. Separate software defects, platform facilities and incomplete native acceptance. A prohibited security bypass is not an implementation option.

Explicit upstream deferral remains: no OpenMausBot upstream fetch, inspection, synchronization, merge or port until separately requested. This overrides the daily upstream rule in root AGENTS.md. Reading the existing local sync ledger is allowed. Approved Obscura/Qutebrowser/Qt provenance work is separate from OpenMausBot synchronization.

Keep main, codex/windows-installer and .github/workflows/package-win.yml untouched. No merge to those branches, tag, installer synchronization, package-version bump or release publication. Package remains 0.1.144. Preserve com.openmausbot.app and com.openmausbot.companion, legacy reads, CUA-only control and the sixteen locale catalogs. Deferred browser_batch, Windows vendor rebuild/static-CRT/Cargo-JSON/stdio/CUA work, old bugs1.txt backlog and optional upstream features remain outside this implementation.

## Verified publication and current workspace

| Scope | Published commit |
| --- | --- |
| Fork release/0.1.144 parent | d1769e311b662270d4a95bdf6ae0aa7e70767122 |
| Original implementation baseline | e6145dcb0d2832d3ffbb69b28f07aaff03ba7c1f |
| Phase 0 security/contracts | 6fddbe03d35a40db50f4435c6dfb395fcc4a217d |
| Phase 1a VPS preview parity | acbb6569ddb3ab36b48848662d3bc8ecc6de9744 |
| Phase 2a guarded browser foundation | 8b88f0f7f85e98d963989c485e73309e93856693 |
| Phase 4a graceful shutdown/guidance | 40e48771251bbdafbb0462680be17a359d1048ed |
| Phase 5a typed fixtures/evidence | 1e1fd280e63ec1ad58ef90dec0fc9fc24c9862b0 |
| Earlier final documentation save | 71fed9aa4828b0a2f3a4b8b85775fa3cbbfb4927 |
| Phase 5b Electron fixture corrections | 5d380bfcb08833206c79ecba9c76ea8e4d028cb6 |
| Phase 5b handoff delivery | c9122b55dd13d10189260a63dfccddd03a897fdb |
| Phase 5c cohesive size extractions | 9cd80f613ebf355df75f5f670d963699529fffd7 |
| Phase 5c evidence/handoff delivery | 5f6328e43fb695672f80e818772ceb1a9361d5b6 |
| Phase 5d viewer admission | 70c42a6d03ee67b46dcd7d13a520455c793831cf |

At this writer's actual read, local HEAD and fetched origin/release/0.1.145 both equal 70c42a6d03ee67b46dcd7d13a520455c793831cf, tree ba409a51003cfbe0a8b6a865428f82190050ad10. Its parent documentation commit is 5f6328e43fb695672f80e818772ceb1a9361d5b6, tree 7f87d98945622f1536c8ab465fd1c92df61f8ef4. Normal push gates passed; no hook bypass or force push was used. Shell GitHub credentials work and publication is restricted to the verified fork release ref.

Actual main checkout: /workspaces/OpenBot, branch release/0.1.145. A detached isolated worktree exists at /tmp/openbot-browser-idle-fix-9cd80f613, based on the published Phase 5c source. Its reviewed viewer fix was transferred to the main checkout and published as Phase 5d. Preserve remaining isolated changes and inspect current status before integrating anything.

At drafting, the main checkout has exactly two uncommitted driver fixture changes: server/drivers/openai-chat-tools.test.ts and server/drivers/openai-chat-safety-floor.test.ts. They were copied by the coordinator for a separate Phase 5e publication. They are independently reviewed and tested, but are NOT part of Phase 5d and are not yet published at this snapshot. Discover any genuinely newer release commit rather than assuming this remains the tip.

This new handoff itself still requires documentation delivery; its future SHA is not known here. No reset/clean/force update to an older checkpoint is authorized. The release branch descends from the fork's release/0.1.144; it is not upstream release/v0.1.145 or similarly named tags. Fetch only the exact fork release ref with --no-tags.

## Reading order and source precedence

1. Actual root and applicable nested AGENTS.md, then latest user instructions, including the upstream override.
2. current.txt latest continuation sections; early inventory is historical and describes some now-landed foundations as absent.
3. imp_update.txt in full. It freezes the implementation/security contracts and supersedes old executable snippets in integrate.txt and fast.txt.
4. This handoff, any genuinely newer one, and the Phase 5c/5b handoffs as historical checkpoints.
5. docs/verification/browser-view-admission-2026-12-03.md, codespaces-resume-2026-12-03.md, native-prerequisites-2026-12-03.md, index-failure-triage-2026-12-03.md and the older dual-browser-foundation-2026-12-03.md.
6. docs/verification/README.md and the relevant mapped headless-cli, browser-live, desktop-viewer, shared-vps-desktop, vps-recovery, group-local-vm and Podman recipes.
7. CONTRIBUTING.md, SECURITY.md, LICENSING.md; docs/upstream-sync.md as history only. Read touched-concern shared-desktop-safety-plan, browser-packaging, linux-desktop, computer-use-integration and mobile/android-strategy documents.
8. Releasing/windows-installer-build documents constrain future release work; they do not authorize frozen workflow or version changes.

Verify actual paths and symbols with rg before editing, using another search tool only when rg is unavailable. Historical context.md, old audit verdicts, temporary tool sessions and dead scratch paths are not current runtime evidence. The historically missing code_apk.txt was not read. Resolve contradictions through actual callers/callees/tests and latest instruction chronology.

## Phase status

| Phase | Completed scope | Remaining acceptance |
| --- | --- | --- |
| Specification/Wave 1 | Frozen foundation contracts and security prerequisites | Verify actual native semantics against the contract |
| Phase 0 | Credential filtering and explicit safe environment inheritance | Preserve the gate under integration |
| Phase 1 | Phase 1a JPEG parity; private executor/base/CLI evidence has advanced | Pinned secure Qt, native profiles/ports/tunnels/install/update and full hardened guest qualification |
| Phase 2 | Phase 2a Vault/routing/lifecycle/host foundations | Concrete verified native provider/transport/production wiring and real auth/egress/lifecycle |
| Phase 3 | Existing legacy package checks; no Obscura bundle activation | Exact native specifications/staging/manifests/licenses/resolution/platform smoke |
| Phase 4 | Phase 4a shutdown/guidance | Real Windows cleanup/relaunch, truthful dual readiness, viewer/mobile acceptance |
| Phase 5 | 5a/5b/5c and now 5d maintenance checkpoints | Remaining software failures, complete green test chain and actual native/platform/mobile qualification |

Subset completion is not parent completion. No release was cut and no native provider was activated.

## Phase 5d implementation and iterative reviews

The full run exposed a real foundation integration defect: BrowserLive.open registered a runtime watch before awaiting an idle close, while the correct runtime guard rejects watches during closing. The fix waits before admission and preserves that guard.

New server/browser-view-admission.ts coordinates bounded pending admission. It shares one underlying settlement observation per session; limits outstanding observations to eight; counts pending plus active capacity at eight globally/two per session; and rejects canceled requests immediately. Canceled request churn removes response/abort listeners and waiter callbacks without accumulating observers behind a hung close.

Successful wait retains cancellation tracking and its capacity reservation through the asynchronous handoff. BrowserLive synchronously rechecks authorization, handles an authorized resume, rechecks capacity excluding its own reservation, invokes the unchanged runtime identity/watch guard and registers the active view. Its finally block releases the reservation. Explicit all/bot/owner closure therefore cannot miss a view between settlement and registration. Ordinary session idle-close notification permits the intended waiting reopen. Other audiences' pending requests remain intact.

Independent review iterations found and corrected pending requests surviving lifecycle closure, unbounded pending allocation, canceled promises retained by unresolved closes, strip-only-incompatible constructor syntax, and cancellation tracking ending before registration. Two separate reviewers cleared the corrected sources. A final denied-lint finding was fixed through safe direct Set iteration without suppression; an independent two-waiter probe verified completion and listener cleanup. BrowserLive remains 998 lines under the unchanged 1000-line cap.

Reviewed final source SHA-256 identities:

| File | SHA-256 |
| --- | --- |
| server/browser-live.ts | 9bc18a979878af7c195545fce44f28d37db7f81cc93071ae2b87b741dfd2a1e3 |
| server/browser-view-admission.ts | 871ccee37ed95c80e4f01ebe951d2e04799ec41f1ccee7a0818002e9148ea311 |
| server/browser-live.test.ts | eda1a672272ca8f6eeb8b793cb4e346c86d515af72637aab821fc53376ff2068 |

## Executed evidence and unresolved test results

| Check | Actual result and scope |
| --- | --- |
| Five isolated viewer/runtime/transition/dual-host/ratchet suites | 270 passed, exit 0 |
| Final main BrowserLive plus size ratchet | 139 passed, exit 0 |
| Independent Node 24 strip-only helper and lifecycle/resource probes | Passed; no deployment transform-types workaround |
| Typecheck with 4096 MiB heap, denied-warning lint, i18n | Passed, exit 0; exactly sixteen catalogs |
| Phase 5d isolated server doctor/bots/fake conversation | Passed once, exact foreground launcher cleanup exit 0 |
| Earlier Phase 5c existing packaged-server build/smoke | Passed; this is not native Obscura bundle proof |
| Earlier full Electron suite | 1513 passed, twelve skipped, one lending timeout; isolated lending file later passed 19/19 without proving the timeout cause |
| Isolated corrected driver fixtures awaiting separate publication | 130 passed across two files, zero skips; independent review clear |
| Related unchanged permission/safety checks | 658 passed plus one helper-startup failure; after its owner corrected strip-only syntax, the sole failed E2E file reran and passed one test |
| Prior complete pnpm test attempt | Ended without final summary or recoverable exit; NOT passed and NOT still running |
| Durable runner real-process self-tests | Passed seven named workflow checks; NOT application/full-suite success |
| Native viewer/package/platform acceptance | Incomplete; actual native subsets are detailed below |

Counts overlap. Do not sum them into an invented unique total. The original related-check command containing an E2E startup failure remains a failed command; its later one-file pass does not retroactively make it green.

Phase 5d functional regressions cover export/native-close ordering, immediate cancellation while close remains unresolved, authorization revocation, response close/error/abort, matching lifecycle closure without closing other audiences, successful-handoff microtask cancellation, capacity/reservation reuse, 64 canceled opens sharing one observation, eight canceled session observations, settlement failure cleanup and backend identity changes. Their controlled protocol/lifecycle fixtures establish real library behavior, not a native browser result.

The old full attempt's last partial summaries were index 322 tests/41 failures, OpenAI tools 121/9, delta-context 47/3, BrowserLive 119/1 and direct-coordination 43/3. No final total or exit exists. No matching runner remains; OOM counters were zero and the cause is unestablished. An interrupted documentation push separately recorded typecheck termination 143 and was retried normally. Do not assign that exit to the full test chain or assume every failure was environmental.

The identified BrowserLive defect is corrected by Phase 5d. OpenAI fixture corrections are separate pending work. Delta/direct-coordination failures and other retained API failures still require exact diagnosis. Thirty-two index failures have direct obsolete Boat configuration setup; the durable index triage separates those from nine other categories. Preserve retained assertions, migrate supported cases to local/VPS fixtures, and make removed-provider cases prove fail-closed behavior. Never restore Boat to satisfy stale setup.

Other catalogued issues include a 25 MiB upload fixture against the retained 100 MiB limit and stale refusal text; an expected persona byte count; restart question/lease/access/reviewer/VPS-deletion/optional broker inventory cases whose exact failures need individual evidence. The optional broker test explicitly configures a synthetic endpoint, so it does not justify restoring a default managed broker.

## Actual isolated server proof

Foreground launch was node --experimental-strip-types scripts/control-omb.ts launch. It printed http://127.0.0.1:21663, exact child PID 137405, temporary data /tmp/openmausbot-verify-data-WxuuM5 and retained server log /tmp/openmausbot-verification-evidence/server-1796302473825-137335.log.

Doctor and bots used that explicit URL and exited 0. One synthetic bot run used 46ae7507-7074-43f6-b3de-24511fb22805, text “Confirm the isolated admission-check fixture completed.”, wait turn, timeout 30 seconds and the same explicit URL. It settled/completed with exitCode 0, thread 9644786c-35ff-4607-a3df-163ffc8c9c55 and reply “hello from fake claude”. No replay. The exact launcher received Ctrl-C and exited 0. Viewer-fixture JSON files retain action/result evidence. This proves startup/conversation/permission-broker flow, not real model or native viewing.

Always use fresh isolated fixtures per docs/verification/README.md, their actual printed URL and supported flags. Never mutate live app state, ~/.openbot, real accounts or browser profiles. Never kill by name, signal a guest PID on the host, or remove a broad temp root. Headless control does not qualify settings/updater/global shortcuts/microphone/native desktop behavior.

## Pending driver fixture subset

The two files in the main worktree are awaiting the coordinator's distinct Phase 5e publication. Their tests preserve runtime source and strengthen boundaries:

- Permission cards use actual canonical mcp__server__tool identities; model-facing names, titles, denials and decision-log contracts stay unchanged.
- Transient HTTP/network failures assert three bounded attempts with identical complete request bodies, tools/messages intact, exact retry events, no permission card and no effects. Existing partial-stream/answered-question no-replay cases remain.
- Both Cerebras catalog models refuse unadvertised browser/computer calls, omit input image data/path, start no prohibited MCP child and preserve failed tool plus assistant continuation events.
- Separate permitted custom-MCP screenshot cases execute one real disposable stdio effect, omit unsupported images, return uncertainty, and do not replay the operation. Positive image transport for other providers remains.

Independent audit report: /tmp/openbot-resume-evidence/driver-fixtures-readonly-review.md. Builder evidence and isolated E2E rerun are recorded in driver-fixtures-resume-summary.txt. Tools-test hash f6609e344cf22e2e708882abb4d5ecf2927b72dddb3849245c3c259d6a7ca0e2; safety-test hash fe93d5ce65194131f0fcab066edea089e64dce7b28858c0e1757cfeb4f3daeba. Actual root rerun/publication may advance after this draft; inspect and preserve it.

## Native components, executor and security evidence

Node 24.22.2, pnpm 10.33.0 and the frozen lockfile are retained. Legitimate Unix sockets work. Docker 29.9.2-2, SQLite 3.53.4 and socat 1.8.0.0 are available. Supported Ubuntu OS libraries fixed the Electron loader; its checker passed 344 modules. Prior executor denials are historical, not current facts.

Docker shares the constrained workspace filesystem. A separately configured private rootless Podman/VFS test facility on /tmp passed 28 actual identity/capability/seccomp/read-only/network/resource/completion/cleanup assertions. It leaves Docker configuration/storage unchanged. The initial private overlay attempt failed actual startup and was not qualified; VFS passed without privileged containers or relaxed safety requirements. Its private graph/runroot/config and complete operation records are outside the repository.

The exact approved XFCE base was acquired in that private facility using the pinned manifest/config/layers, preserving docker.io/trycua/xfce-cua digest sha256:274eb636f5cf3fc58f705916ee72b7a701270b3877369d08533a385c5325be9b. This is not an app image-layer bump.

Actual Obscura 0.2.8 CLI/version and worker stdio probes passed in that base under verified guest UID 1000, bounded SETUID/SETGID capabilities, read-only root, network-none, explicit environment and resource limits. Exact test container cleanup was recorded. CDP, real state import, egress, Qt/display and provider/package acceptance remain open; a network-none version probe is not browser egress qualification.

The measured standard Linux archive is 72326697 bytes, SHA-256 f651a7f478affbc386d2b1a64b8583893b7d81760fb00de7b1ce75a7f8c244ec. Its independently inspected ELF pair hashes are obscura 5d12335cce2dcee0d70c890210108f71d1ff283fd6698f772d3a796bc448807c and obscura-worker 89eb5d3e4edb2e8ac048972e31bd2cbeaf753341a1e3491f7ff7f173e0e38179. The archive contains no LICENSE/NOTICE/dependency inventory. Preserve exact reviewed byte identities and required notices; do not equate executable presence with package readiness.

Independent source and contextual workflow review associates the published bytes with exact source 2a79d28c6cca58949a96f54c859be32d075ee3e2. The earlier tag/changelog difference is explained by two sponsor-only commits. Build/publish logs and publisher checksum agree; no signed or locally reproduced archive binding was obtained. Do not call contextual evidence cryptographic attestation, and do not invent a mandatory attestation requirement the user did not impose.

Source review found deferred named-world scripts discard worldName and run in the page runtime; getCookies ignores URL filtering; broad MCP import can partially restore and lose ordinary hostOnly information. Private native storage-dir seeding is only a candidate and must prove actual fresh-profile ownership, field/session semantics, context binding, imported-state readback, lifecycle compatibility and egress. No page-world secret injection or raw/broad model privilege is acceptable.

Existing legacy agent-browser 0.37.0 and Google Chrome for Testing 153.0.8010.47 artifacts were measured/staged with license files and 297 inventory entries; structural smoke and actual version probes passed. Real legacy browser smoke stops at the existing Linux non-container sandbox guard on this Codespace. The complete live/recovery tests remain implemented in scripts/verify-browser-live.ts and scripts/testing/browser-recovery-smoke.ts, awaiting the appropriate host. Preserve that guard and the mapped recipe.

Qt acquisition/security review is ongoing, with no production tuple selected or installed. Earlier 6.11.0 and 6.11.2 candidate downloads are measured artifacts, not approved production dependencies. The coordinator's current primary-source review identifies affected 6.9–6.11.3 WebEngine releases and a fixed family/backport path in [the Qt advisory](https://www.qt.io/blog/security-advisory-cve-2026-111497-qt-webengine). Verify actual source/build patch inclusion rather than inferring safety from version or upload date. [The separate Chrome/WebEngine advisory](https://www.qt.io/blog/security-advisory-chrome-153-0-8010-48-webengine) must not be misread as proof that the legacy Linux Chrome 153.0.8010.47 lacks the corresponding September fix; the coordinator confirmed its Linux patch equivalence to Windows .48. Broader security currency and actual Qt qualification remain open.

## Durable complete-suite execution workflow

The previous long run's lost exit requires a new complete-chain execution with durable process/result evidence. Fully implemented standalone scripts now exist only under /tmp/openbot-resume-evidence: durable-suite-runner.mjs, durable-suite-control.mjs and durable-suite-selftest.mjs. No actual full suite has been started by this new harness.

Seven named real-process self-test checks passed: closed parser/environment allowlist, exit 0 with stdout/stderr, exact exit 7, actual self-SIGTERM, ENOENT spawn error, detached launcher survival with bounded owned-group TERM/KILL, and runner SIGKILL remaining explicitly unknown without an invented result. Metadata/log permissions were checked. Evidence durable-suite-selftest.log, durable-suite-runner-report.md and /tmp/openbot-durable-suite-selftest-H5DEhX/selftest-result.json.

Actual mode fixes the command to pinned pnpm test, requires a clean detached exact SHA/tree, constructs a minimal environment/private HOME/TMP without host credentials or CI/exclusion/golden flags, records process-start identity and fsynced atomic 0600 start/result JSON plus full output. Launch/status/verified stop are separate from runner lifetime. Missing final observation after runner death remains unknown. Independent harness review and actual validation on the coordinator-provided post-Phase-5e immutable snapshot are still required. Its self-tests are not application/full-suite success. /tmp durability does not survive executor deletion, and the owned child-group scope does not assert universal tracking of deliberately separate descendant sessions.

## Frozen implementation contracts

Keep the Phase 0 explicit safe environment allowlists, case-insensitive secret stripping and vouched per-instance OPENMAUSBOT_COMPANY_API_KEY exception. No blanket OPENBOT_/OPENMAUSBOT_ propagation. Preserve 1280×720 JPEG quality 75, no upscaling, jpeg: stripping, complete returned-image validation and PNG fallback.

Routing defaults autonomous/read-only work to Obscura, escalates interaction/auth/viewer demand to pinned Qutebrowser, and preserves explicit user/operator Chrome. Entirely missing provider refuses before state selection/mutation, notice, retirement or startup. An installed provider needs three actual safe infrastructure attempts counted once; success resets. Selector/HTTP404/cancel/refusal/takeover are not infrastructure failures. Persist pinned Chrome and await delivered user-visible notice before any Chrome spec/preparation/dispatch; logging or failed notifier is insufficient. Never replay uncertain dispatched mutation.

Provider available/resolve/prepare/export/hydrate/teardown remain frozen. Availability is capability, not readiness. Under a serialized logical session and live generation/resource claim: pure resolve computes the exact plan and closes all probes without reservations/startup; retire/export/close old backend; only then prepare exact identity/namespace/connection/egress; revalidate then connect/dispatch. Failed export, busy ownership or uncertainty prevents next startup. Recheck through every await and nested export/close; distinguish own barrier from busy checks, preserve the authorized logical claim and clear stale snapshots/refs/step frames/tools/viewport. Skip standard Chrome launch for both dual namespaces.

Thread state is bounded to 500/24-hour TTL with active-transition protection. Session pattern is ^[A-Za-z0-9_.-]{1,96}$ and namespace ^[a-z0-9]+(?:[-_][a-z0-9]+)*$ participates in profile identity. No colon suffix. Dual idle default is 300000 ms with bounded explicit configuration precedence; 60000 ms is sweep cadence.

Vault remains AES-256-GCM, validated 32-byte key converted from hex, random 12-byte IV, private/exclusive PID+UUID temporary files, atomic replacement and whole canonical-dataDir/bot transaction serialization. Only ENOENT returns null; corruption/auth/I/O errors throw. No lossy bot filename collision or secret logs. Raw export CDP is Qutebrowser-only with top-level sessionId. Prefer proven native Obscura state import, otherwise only the exact restricted target capability/isolated world openbot_auth_vault; actual compatibility is a prerequisite. No global Cookie header or omb-cdp policy widening.

Host-only is explicit flag OR __Host- OR dotless domain; validate exact/domain label/public suffix/prefix/path/protocol/expiry/SameSite/context, preserve session cookies and verify actual name/domain/path/value/security tuples. Required dropped cookies escalate. Readable empty storage deletes stale origin; unreadable means unknown. Fresh disposable hydration target only; cookies/localStorage only, 16 MiB vault, 64 page targets. No implied sessionStorage/IndexedDB/service-worker migration.

Host preparation carries actual prompt/thread through browserIntegration fifth options; internal MCP reuses its existing authorized thread/capability/session. Hydration captures/revalidates context inside session lock and runtime action/lane ownership. Pending hydration blocks idle close and delays takeover. Viewer/control export reaches actual authorized secondary/group contexts with visibility rechecked under lock. Actual routes are viewer-close and computer/control release; computer/leave is absent. Await exports before ordinary destructive close and within bounded shutdown. CDP alone grants no person's-own-Chrome egress exception.

Linux Qutebrowser teardown verifies process identity/profile before TERM, waits at most three seconds, checkpoints verified cookie WAL, then KILLs only matching survivors within the eight-second global budget. Missing DB may skip; missing SQLite with existing DB throws. Never host-signal guest or reused/exited PIDs. Guest-specific teardown still needs implementation/qualification. Electron private graceful shutdown waits actual exit up to 9500 ms before bounded asynchronous Windows taskkill /T /F, 2000 ms per attempt, fallback/final bounds. Real Windows cleanup/IPC/relaunch proof is still required.

BrowserLive v1 SSE is distinct from Chrome-only v2/files/downloads. Android SSE and noVNC are separate; absolute HTTPS host, bearer/Origin/ownership/reconnect rules and Companion relative rewriting require actual acceptance. Companion :8810 rejects Origin before token checks.

Native activation gate remains before image8/provider/pin/staging/manifest/package activation. Require exact reviewed binary/worker/license identities, actual CLI/CDP/state/egress and hardened pinned Qutebrowser/PyQt6/WebEngine/display proof. Approved target keeps DISPLAY=:1, cap-drop ALL plus SETUID/SETGID, inline Dockerfile RUN with no COPY, hashed isolated persistent profiles, guest-namespace ephemeral loopback CDP and verified private docker-exec/SSH socat stdio with no published CDP. Install/update exact bytes in the actual runtime, preserve flock/traps/child FD hygiene. Packaging must extend specifications/staging/resolution/manifests/notices/after-pack/platform smoke together, without runtime self-update or arbitrary packaged-Linux PATH fallback.

## Permanent exclusions

No Boat/boat.dev/BOX_TOKEN/BOAT_CI/boat-xlarge, hosted accounts/sign-in/Starter/billing/Team Clouds, Relay/serve --relay/phone relay, hosted Admin/cloud-home deployment/HTTPS tunnels, guest Meet/Teams/Jitsi bots, ModelGo/Kiro, default managed Composio broker, SMTP sign-in, @devs/report_bug telemetry, mandatory gcloud or default-on PostHog/autocapture/pageviews/surveys/remote flags. Retain legitimate user-configured optional services and self-hosted Tailscale/Caddy/nginx. Dormant files do not authorize hosting activation.

No Ungoogled Chromium/Helium, Steel, browser-use, Playwright MCP, Chrome DevTools MCP, browserless, Lightpanda, sharp, Python asyncio Qutebrowser bridge/computer server, non-CUA axstream/cliclick/robotjs/nut.js/xdotool/uinput, privileged app container, Wayland bypass or decorative overlay. Preserve Linux --no-overlay and SquashFS 0755/0775 safety.

Never alter BATCH_RUNNERS blocking run_steps/run_script; browser_batch/eval batching remain deferred. No MCP inputSchema oneOf/anyOf/allOf/const/format. Groq/Cerebras remain text-only. No runtime binary updater, unverified native pins, MinGW rusty_v8/unverified dynamic runtime, unsigned publisherName, dist-server commit or Actions artifact treated as updater feed.

No public Docker/VNC/CDP/harness listener or public Codespaces forwarding, wildcard remote-allow-origins, hardcoded Qutebrowser 9223, leading -- in c.qt.args, shell:true/unsafe cmd.exe quoting, secrets in logs/argv, blanket credential inheritance or global Cookie header. Obscura must not receive NO_PROXY/no_proxy/AGENT_BROWSER_PROXY_BYPASS or Chrome-only state/profile/extension/headed/args settings. No raw export privilege in model hydration, permission broker/owner/claim/egress bypass, shared VM/VPS deletion for one bot, or uncertain mutation replay.

omb-cdp still forbids Runtime.enable/addBinding, Console.*, Debugger.*, Profiler.*, HeapProfiler.*, Tracing.*, SystemInfo.* and Network.getAllCookies. No frozen branch/workflow/version/app-ID change, extra languages, upstream ref collision, weakened tests, raised ratchets, correctness-lint suppression, unlinked verification docs, live profile testing or invented independence/native readiness. Preserve en,de,es,fr,hi,it,ja,ko,pl,pt-br,ru,tr,uk,vi,zh,zh-tw. Comments follow root AGENTS: external/versioned constraints, contracts, attribution or security facts only; no narration/history/banners/commented-out code.

## Limitations in the required format

| Limitation name | Severity | Solvable or not | Description | Potential solution | Potential bypass and its consequences |
| --- | --- | --- | --- | --- | --- |
| Complete test-chain result missing | High | Solvable with execution and fixes | Previous long run ended with partial failures and unknown exit. | Finish coherent fixes, review the durable runner and execute the exact immutable snapshot. | Partial logs/self-tests/separate stage passes cannot stand for full success. |
| Durable-runner actual validation | High for next full-run evidence | Awaiting assigned snapshot/review | Workflow self-tests passed; actual post-publication pnpm test is not started. | Independently review and launch with verified clean detached SHA/tree and pinned dependencies. | An invented result or an unverified mutable source run would undermine qualification. |
| Legacy browser sandbox host | High for package qualification | Requires suitable host | Existing real legacy smoke refuses this container host. | Execute complete retained tests on the appropriate unprivileged non-container host. | Removing .dockerenv or disabling sandbox changes the evidence and is prohibited. |
| Qt security and hardened display | Critical for native activation | Conditional on a secure verified tuple | Downloaded candidates are not selected/installed/qualified; vulnerable tuples cannot ship. | Verify patch content, exact artifacts/notices, then actual hardened XFCE/Qt startup. | Choosing known affected dependencies or weakening caps/display checks compromises production. |
| Native storage/CDP/egress | Critical | Conditional on actual compatible tests | CLI/worker passed, but CDP/hydration/network enforcement remain unqualified. | Complete real private target-scoped tests, readback and network refusal before wiring activation. | Page-world injection, broad cookies or mock-ready provider violates the contract. |
| Original Docker storage capacity | High for that store | Private test facility now available | Docker shares workspace capacity; private rootless Podman/VFS on /tmp was qualified. | Use the recorded private fixture store and budget production/build/package storage separately. | Moving Docker or broad prune risks user data; test VFS is not production capacity proof. |
| License inventory | High for native packaging | Solvable with verified notices | Obscura archive has two binaries and lacks notices/dependency inventory. | Assemble exact source/build-linked required notices and verify package inventory. | Executable/version presence alone cannot qualify distribution. |
| Windows/macOS/Android targets | High | Requires appropriate runners/devices | Linux probes do not establish packaged Windows cleanup or mobile authenticated viewing. | Real disposable platform/package/device acceptance. | Injected logic tests do not justify platform readiness claims. |
| Local Pillow test dependency | Low for affected conversion test | Solvable in test setup | Earlier real JPEG conversion case skipped because local Pillow was absent. | Supply the appropriate test dependency and run the full existing case. | Fake transfer/PNG checks are narrower and cannot substitute for conversion proof. |
| Temporary evidence | Medium | Requires retention | /tmp survives ordinary launcher exit but may disappear with executor loss. | Commit meaningful results and use authorized durable artifacts where appropriate. | Dated paths/PIDs/URLs cannot promise future availability or reusable endpoints. |

## Owner locks and exact next work

Coordinator owns main integration, Git/publication, current.txt and verification report/index. The driver-fixture builder owns its two isolated test files; their audited main copies are coordinator-owned for Phase 5e staging/publication. executor_resume owns assigned private actual native qualification, not production activation. driver_fixtures_resume owns assigned Qt artifact/security research and has no approval to install/activate vulnerable candidates. This writer owns only this new main-repo handoff plus its separately assigned outside-repo durable harness files. No worker commits/pushes or edits another owner's files.

1. Verify actual checkout/instructions/local and remote SHA/tree/version/status before editing. Preserve newer/user work. Fetch only git fetch --no-tags origin refs/heads/release/0.1.145:refs/remotes/origin/release/0.1.145. Review concurrent changes; safe fast-forward only. Never reset/clean/force-push or fetch upstream/all refs/tags.
2. Reconcile actual Phase 5e status. If its two fixture corrections remain pending, complete exact root focused/static checks, review staged scope, publish separately and verify remote SHA/tree. Then assign a dedicated post-push writer. If already advanced, read that new handoff instead of replaying this checkpoint.
3. Preserve the old full attempt as incomplete/unknown. Review the durable runner and supply the verified post-publication immutable detached snapshot, existing pinned dependencies and exact source identity. Launch only that actual complete chain with durable command/log/exit/signal/cleanup evidence. Missing result after runner death is unknown, never passed. Diagnose every failure/skip individually, including index, delta/direct coordination and unresolved lending behavior.
4. Keep retained feature tests complete and functional. Correct obsolete Boat setup through fail-closed coverage and supported local/VPS fixtures; preserve permission/queue/ownership/notification/routine/assertion meaning. Maintain 100 MiB upload limits, no replay after partial effects, canonical grant identities and text-only providers. Review and re-audit each coherent correction; do not hide failures or add sleeps.
5. Continue official browser dependency acquisition and complete real native acceptance in the qualified private executor. Pin a secure compatible Qt/PyQt/Qutebrowser tuple only after patch/license/artifact review. Establish actual CDP, safe state import, session/hostOnly/cookie/storage/logout/restart/multi-tab isolation and true egress refusal. CLI/protocol subsets are not full native readiness.
6. Only after the native prerequisite passes, implement full provisioning, persistent isolated guest profiles, ephemeral guest ports/private tunnels, install/update and concrete production provider/transport in the frozen resolve-retire-prepare order. Verify cleanup, owner/generation/audience barriers, cancellation/takeover/idle/shutdown and no uncertain replay.
7. Complete exact native bundle staging/manifests/resolution/notices/after-pack/platform smoke together. Add truthful dual readiness only after real capability. Qualify Windows shutdown/relaunch and separate v1 SSE/HTTPS noVNC Companion/Android behavior; retain explicit Chrome-only v2/file limits until qualified.
8. Before any phase push, inspect exact intended staged files, diff checks, secrets/banned items, version/frozen paths and expected remote head. Run meaningful checks and normal hooks with 4096 MiB heap. Push only exact HEAD to the fork release ref, re-fetch and verify tree/SHA, then subagent handoff. Documentation delivery does not recurse.
9. Keep the release gate open until a completed successful applicable pnpm test chain plus type/lint/i18n/Electron/ratchet/package gates and actual native/auth/egress/platform/mobile acceptance exist. Version/release publication is still deferred. Branch publication is not a release and incomplete parent phases must stay explicitly partial.

Durable primary evidence is in the verification documents above. Temporary evidence includes viewer-root-final-focused.log, browser-admission-validation.log, viewer-typecheck-root.log, viewer-lint-root.log, viewer-i18n-root.log, viewer-fixture JSONs, both independent viewer reports/probes, driver-fixtures-resume-summary.txt, driver-fixtures-readonly-review.md, native CLI/worker operation records, Podman qualification/acceptance and durable-suite-runner-report.md. Preserve meaningful claims in committed reports; never expose credential environment or treat temporary logs as permanent endpoints.

Report the concrete completed scope and exact published identity first, then what changed, executed versus awaiting tests, all failures/skips/limitations and next acceptance. Continue authorized work without repeated permission loops or technical-gate weakening.
