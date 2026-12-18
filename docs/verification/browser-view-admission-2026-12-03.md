# Browser view admission verification — 3 December 2026

Phase 5d corrects viewer admission across idle close. It preserves the runtime closing/ownership/engine guard. Native Dual-Engine operation and release qualification remain incomplete; version is 0.1.144.

## Change and review

The full run reproduced a real integration regression: BrowserLive registered a watch while BrowserRuntime was closing, before it could await settlement. New admission waits before registering a watcher, checks current authorization again, verifies backend identity through the unchanged runtime guard, and enforces capacity before and after the wait.

Pending requests participate in explicit closeAll, bot-close and owner-close cancellation. Ordinary session idle-close notification permits the intended waiting reopen. Cancellation settles the request immediately and removes its response/abort listeners. Admission holds the successful reservation through the asynchronous handoff until the synchronous authorization, resume, capacity, watcher and viewer-map registration completes. It releases that reservation in finally. Matching closure therefore cannot miss a request between settlement and registration.

The extracted server/browser-view-admission.ts shares one close observation per session, bounds outstanding observations to eight, and bounds pending plus active views to eight globally/two per session. Canceled churn does not accumulate observers or retained viewer callbacks behind an unresolved close. BrowserLive remains 998 lines under the unchanged 1000-line threshold.

Two independent agents reviewed actual callers, cancellation/resource ownership and direct Node probes. Iterations found and corrected: pending requests surviving lifecycle closure, unbounded pending allocation, cancellation promises retained by a hung close, strip-only-incompatible constructor syntax, and cancellation tracking ending before registration. Both reviews cleared the corrected implementation. A final denied-lint finding was fixed through direct safe Set iteration; an independent two-waiter probe verified settlement/cleanup, without suppressing the rule.

## Executed checks

| Command/scope | Actual result |
| --- | --- |
| Isolated five suites: BrowserLive, BrowserRuntime, engine transition, dual host and file-size ratchet | 5 files, 270 passed, exit 0 |
| Final main-checkout BrowserLive and file-size ratchet | 2 files, 139 passed, exit 0 |
| Independent Node 24 strip-only helper import and functional probes | Passed; no transform-types deployment workaround |
| Typecheck with 4096 MiB heap | Passed, exit 0 |
| Full lint with denied warnings | Passed after correcting the unnecessary spread |
| i18n | Passed, exactly 16 catalogs |
| Actual isolated server doctor/bots/fake conversation | Passed; one completed turn; exact foreground launcher cleanup exit 0 |
| Full pnpm test from prior snapshot | Incomplete, exit unknown; no runner remains and no final summary exists |
| Native viewer/package/platform acceptance | Unqualified; see below |

The executable regression scenarios cover actual runtime close/export ordering, cancellation before close completion, revocation while waiting, response close/error/abort, targeted lifecycle closure without canceling other audiences, successful-handoff microtask cancellation, two/session and global observation bounds, 64 canceled requests sharing one observation, reservation reuse, barrier failures, and backend identity change. Unit protocol fixtures and controlled lifecycle scheduling establish library behavior; they do not establish a real browser or model result.

Exact validation logs under /tmp/openbot-resume-evidence/: browser-admission-validation.log, viewer-root-final-focused.log, viewer-typecheck-root.log, viewer-lint-root.log, viewer-i18n-root.log. Independent reviews/probes: viewer-review-resume.md, viewer-readonly-audit-report.txt, viewer-readonly-audit-probe.mjs and viewer-readonly-audit-probe.log. Main source transferred from isolated /tmp/openbot-browser-idle-fix-9cd80f613 only after hash-checked independent review. No driver fixture edits are included in this subphase.

## Isolated action/result evidence

Foreground: `node --experimental-strip-types scripts/control-omb.ts launch`. Printed URL http://127.0.0.1:21663, child PID 137405, temporary data /tmp/openmausbot-verify-data-WxuuM5, retained log /tmp/openmausbot-verification-evidence/server-1796302473825-137335.log.

Doctor and bots used that explicit URL and exited 0. The run used synthetic bot 46ae7507-7074-43f6-b3de-24511fb22805, text “Confirm the isolated admission-check fixture completed.”, wait turn, timeout 30s, same explicit URL. Receipt: ok, settled/completed, exitCode 0, thread 9644786c-35ff-4607-a3df-163ffc8c9c55, reply “hello from fake claude”. No replay. Exact launcher received Ctrl-C and exited 0. Evidence: viewer-fixture-doctor.json, viewer-fixture-bots.json, viewer-fixture-run.json. No live app/profile/account data used. This proves startup/conversation/broker flow, not native viewer behavior.

## Full-suite and native limits

The prior complete-chain attempt is no longer running. Session 57882 cannot be recovered; no matching Vitest process remains. The log ends after partial summaries: index 322/41 failures, OpenAI tools 121/9, delta-context 47/3, browser-live 119/1, direct-coordination 43/3. No final total or exit was recorded. OOM counters were zero; the cause is unestablished. The separately interrupted documentation push recorded typecheck termination 143 and was retried normally. Never call that test chain passed or label every failure environmental. The corrected viewer case addresses only its identified defect; other failures remain separate work.

Existing pinned legacy artifacts were independently staged and verified: agent-browser 0.37.0 and Google Chrome for Testing 153.0.8010.47, 297 inventory entries and license files, structural smoke and actual version probes passed. Full native bundle smoke stopped at the existing Linux non-container sandbox guard before creating a browser fixture. The guard was preserved. Fully implemented live/recovery testing remains in scripts/verify-browser-live.ts and scripts/testing/browser-recovery-smoke.ts, with the mapped browser-live.md recipe, awaiting an appropriate qualified host. No dummy readiness implementation or substituted native result was added.

The private rootless Podman/VFS facility passed 28 actual security/resource assertions, leaving Docker unchanged; the approved pinned XFCE base was acquired there with exact manifest/config/layer identities. Actual Obscura 0.2.8 CLI/version and worker stdio probes subsequently passed in that base with verified guest UID1000, SETUID/SETGID cap bound, read-only root, network-none, explicit environment and bounded resources. CDP, safe hydration, real egress, hardened Qt, concrete provider/packaging and platform acceptance remain distinct open gates. No production provider, image layer or native manifest was activated by this fix.

## Limitations in the requested format

| Limitation name | Severity | Solvable or not | Description of limitation | Potential solution | Potential bypass and its consequences |
| --- | --- | --- | --- | --- | --- |
| Interrupted complete test run | High for qualification | Solvable with reliable execution and fixes | Prior long run ended without summary or recoverable exit. | Finish known corrections and use an owned runner with durable command/source/exit records for a new full chain. | Partial logs or isolated passes cannot substitute for full success. |
| Packaged browser sandbox host | High for native package qualification | Requires suitable host | Existing Linux live smoke rejects this container host. | Run the complete existing test on an unprivileged non-container supported host. | Removing markers, disabling sandbox or calling structural checks live proof would invalidate qualification. |
| Native Dual-Engine proof | Critical for activation | Conditional on compatible actual tests | Safe native storage/egress/Qt/provider/platform gates remain open. | Complete exact-binary disposable acceptance and required integration. | Mock-ready providers, page-world secret injection or wider privileges violate the contract. |
| Workspace image capacity | High for original Docker store; private test facility available | Addressed for disposable testing | Docker shares the constrained workspace; verified private rootless VFS storage on /tmp provides capacity. | Use the qualified private fixture store and appropriate production runner/storage. | Private test storage does not prove production deployment or package capacity; Docker was not relocated or weakened. |

Report executed library/integration proof separately from awaiting native/platform tests. Preserve upstream deferral, frozen main/installer/package-win scope, version/application IDs, all sixteen locales and the security restrictions in imp_update.txt.
