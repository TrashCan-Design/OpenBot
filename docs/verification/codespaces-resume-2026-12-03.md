# Codespaces continuation — 3 December 2026

Phase 5b corrects two Electron fixtures. Native activation and the release gate remain open. Package version remains 0.1.144.

## Starting state and facilities

The clean checkout on release/0.1.145 started at e6145dcb0d2832d3ffbb69b28f07aaff03ba7c1f, tree b48f902a299d29d627ec67518a16f2f09c2a8736. An explicit no-tags fetch of the fork release ref verified 71fed9aa4828b0a2f3a4b8b85775fa3cbbfb4927, tree f1acf85b352748e0297b57a07d182db7a344b216. A safe fast-forward recovered the six published commits. A second fetch after the user's latest-pull instruction found no newer commit. No upstream fetch or inspection occurred. GitHub reports push permission to TrashCan-Design/OpenBot.

Node 24.22.2 and pnpm 10.33.0 satisfy the pinned requirements. Frozen-lockfile installation completed, exit 0, without dependency manifest or lockfile changes. Existing allow-build policy skipped core-js/workerd lifecycle scripts; no build-policy override was used. Host: Ubuntu 24.04 x86_64, approximately 8 GiB RAM. Workspace free disk was approximately 5 GiB after setup.

A disposable Unix socket create/bind/connect/cleanup returned `ok`. Docker 29.9.2-2 downloaded and executed BusyBox 1.37.0 at sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec, exit 0, non-root, read-only root, network disabled, all capabilities dropped, no-new-privileges, bounded memory/CPU/PIDs, no mounts or public ports, automatic exact-container cleanup. This proves daemon execution only. SQLite 3.53.4 and socat 1.8.0.0 are available.

Obscura/worker, Qutebrowser/PyQt6/WebEngine, display/XFCE/Xvfb, approved agent-browser/Chrome and ADB were absent at initial inspection. Actual hardened XFCE, binary provenance, CLI/CDP, hydration and egress evidence remain missing. No real Windows/mobile runner is qualified. Source remains image layer 7, no concrete production provider, no install_obscura and no native bundle activation. Review disk capacity before any large image acquisition.

## Fixture changes and review

The cloud-home fixture referenced absent rememberCloudHome. It now extracts the actual connection and hosted-account refusal functions, asserts refusal before window opening, persistence, navigation, probes or dialogs, and retains explicit synthetic-client connection/activation checks. No hosted behavior was restored. The sharing fixture uses its disposable Plans child folder instead of the broad temporary directory; path safety is unchanged. Independent read-only caller/callee review found no blocker.

| Check on 71fed9aa plus the two fixture edits | Result |
| --- | --- |
| Focused two Electron fixture files | 50 passed, zero skips, exit 0 |
| Unchanged shared-drive security tests | 6 passed, zero skips, exit 0 |
| Focused lint and diff check | Passed |
| Typecheck with 4096 MiB heap | Passed, exit 0 |
| Full lint | Passed, exit 0 |
| i18n | Passed, exactly 16 catalogs |
| Full Electron node suite | 1513 passed, 12 skipped, one failed, exit 1 |
| Electron syntax | Initial loader failure resolved by supported Ubuntu OS libraries; rerun passed 344 modules, exit 0 |
| Full pnpm test | Started on the stable extraction snapshot; still running, no completed result |
| Native/package/platform/mobile acceptance | Unqualified |

The full Electron failure is electron/lend-automatically.node-test.mjs, “a grant kept from before keeps its folders, which Files keeps copies of, and the terminal its account lent, as the menu's switch”: timeout waiting for command answer at line 281. It is an unresolved observation, not attributed to socket denial or declared a baseline failure. The isolated lending-file rerun passed 19/19, zero skips, without edits. Exact timeout cause remains unresolved; the shell-PATH probe and result deadline both use five seconds, a candidate requiring further investigation. The existing twelve skips remain platform-specific; their exact annotations are retained in the full log. No skips were added.

The five size-ratchet source files were rechecked byte-identical to e6145dcb0 before subsequent maintenance. Their old failures remain until cohesive extractions pass. No limit changes are authorized.

## Isolated conversation evidence

Foreground command: `node --experimental-strip-types scripts/control-omb.ts launch`. Printed URL http://127.0.0.1:20522, exact child PID 23273, disposable data /tmp/openmausbot-verify-data-uKyyfS, retained server log /tmp/openmausbot-verification-evidence/server-1796297716093-23111.log.

Doctor and bots used that explicit URL, exit 0. Doctor reported no problems and unavailable agent-browser warning. The run command used bot ed4ad58f-9a2c-459c-a5c4-1b0f3f6bb7a4, text “Reply with the fixture verification result.”, wait turn, timeout 30s, and that explicit URL. Result: settled/completed, thread d9ca406b-55af-468f-bf88-8570958e84e6, one execution, reply “hello from fake claude”, successful synthetic Bash activity. No retry/replay. Launcher received Ctrl-C and exited 0. This proves the fake conversation/broker flow, not native browser or real model behavior.

Raw logs and JSON: /tmp/openbot-resume-evidence/install.log, electron-fixtures-before.log, electron-fixtures-after.log, shared-drives.log, electron-full.log, typecheck.log, lint.log, i18n.log, electron-syntax.log, docker-pull.log, docker-execution.log, fixture-doctor.json, fixture-bots.json, fixture-run.json. Temporary paths are dated evidence, not reusable endpoints. No live app/accounts/profiles were mutated.

## Continuing gates

Resolve the new Electron failure individually, rerun syntax after legitimate OS dependencies, complete full applicable tests, and fix ratchets through cohesive extraction. Native provisioning/provider/package activation still requires exact reviewed bytes, licenses and actual hardened Qt/hydration/egress qualification. Preserve upstream deferral, frozen main/installer/package-win scope, version/application IDs, security boundaries and all exclusions in imp_update.txt. Publish tested subsets only to the fork release branch, then assign a subagent to write the next complete handoff.

## Codespaces limitations in the requested format

| Limitation name | Severity | Solvable or not | Description of limitation | Potential solution | Potential bypass and its consequences |
| --- | --- | --- | --- | --- | --- |
| Workspace disk headroom | High | Solvable with storage | The 32 GiB workspace had about 3 GiB free after setup; Docker shares this filesystem. | Expand storage or use a suitable build runner. | Disposable archives/logs can use /tmp with about 39 GiB free, but temporary evidence can expire and this does not qualify image/package capacity. |
| Long serial verification | Medium | Solvable with time/capacity | Historical scheduling weights total about 105 minutes over 363 measured files; actual full chain is pending. | Retain complete logs/status and allow the full run to finish. | Focused runs aid diagnosis; subsets cannot stand for a complete successful pnpm test. |
| Native prerequisite gap | Critical for activation | Conditional on qualification | Approved Obscura/worker and hardened Qutebrowser/Qt startup, hydration and egress evidence are missing. | Verify exact bytes, provenance, licenses and actual behavior in disposable guests. | Continue independent work; mocks or weakened policy cannot qualify activation. |
| Windows/Android targets | High | Requires other facilities | This Linux Codespace cannot prove packaged Windows cleanup or actual Android viewer behavior. | Appropriate platform runner and disposable device/emulator. | Injected tests prove logic only; platforms stay unqualified. |
| Electron shared libraries | High for checker; setup resolved | Yes | Initial checker failed on missing runtime libraries; distro library installation resolved all ldd missing entries. | Rerun the exact Electron check; OS setup logs retain evidence. | Node-only syntax checks would provide narrower evidence; no GUI/native readiness follows. |

Working Unix sockets and real disposable Docker execution replace the prior executor's corresponding blockers. No broker, egress or native prerequisite bypass is permitted. Inherited driver fixture/contract failures are software failures, not Codespaces facility limitations.

The subsequent full run completed its first file: server/index.test.ts reported 322 tests, 41 failures, about 421 seconds. Detailed individual classification remains pending. Several names concern removed Boat behavior, while other retained paths also fail; no blanket environmental/baseline claim is made. Existing packaged-server build/smoke after extraction passed, exit 0.

## Phase 5c — cohesive size-ratchet extractions

Five inherited violations were reduced through unchanged-body module extraction, preserving public exports and existing thresholds. Container image constants, wheel pins and the Dockerfile builder moved to server/container-image.ts; ACP image/reasoning helpers to separate leaf modules; OpenAI delivered-message replay to server/drivers/openai-chat-replay.ts; routine clones to server/routine-clone.ts; skill wire interfaces to shared/skills-wire.ts with public type reexports. No native installation, pin change, image bump or policy activation occurred. Independent agents reviewed each builder's caller/callee and exact moved bodies without findings. No tests/assertions or ratchet limits changed.

| Original file | Resulting lines | Existing limit |
| --- | --- | --- |
| server/container-computer.ts | 1160 | 1225 |
| server/drivers/acp/core.ts | 1753 | 1755 |
| server/drivers/openai-chat.ts | 977 | 1000 |
| server/routines.ts | 1557 | 1570 |
| shared/wire.ts | 992 | 1000 |

Container/VPS and size ratchet: three files, 148 passed, one skipped, exit 0. The skip is the real local Pillow JPEG conversion test; local Python Pillow is absent. Fake transfer validation and PNG fallback tests passed. Routine and final size-ratchet run: two files, 196 passed, exit 0. Packaged-server build/smoke passed, exit 0, including all 13 spawned proxy paths, packaged CLI/MCP/backup worker/container launcher/desktop entry/enterprise discovery. Counts overlap.

Seven driver suites completed 479 passes and 11 failures (two failed files/five passed), exit 1. All eleven failing identities reproduced against an archived pre-extraction 5d380bfcb tree with existing dependencies: tools suite 112 passed/9 failed; safety-floor suite 5 passed/2 failed. Six assertions use stale permission names versus canonical mcp__server__tool; three expect a single request despite bounded transient retries; two Cerebras cases expect forbidden vision/browser behavior. No extraction-specific regression was identified, but those failures remain open. Do not enable Cerebras vision or weaken assertions to make them green.

Evidence: container-ratchet.log, routine-ratchet-final.log, driver-ratchet.log, driver-baseline-tools.log, driver-baseline-safety.log, packaged-server-ratchet.log under the evidence directory above. Full pnpm test continues on this stable source snapshot; early index failures mean the release gate remains open regardless of this maintenance subset.
